# Strata Vault Kit Specification

This document is the authoritative kit reference for the Strata Vault Protocol. It provides a third party with everything needed to configure, deploy, and verify an instance without inspecting contract source code.

It covers:
1. **Core Invariants & Testable Properties**
2. **Deploy-Time Parameters & Runtime Configuration**
3. **Role & Authority Matrix (Privileges & Anti-Capabilities)**

---

## 1. Protocol Invariants & Testable Properties

The contracts enforce a set of mathematical and state-machine invariants across all operations. Each invariant is stated below as a formal, testable property matching the on-chain test suite.

### Invariant 1: Escrow Stays, Only Free Reserve Moves
- **Definition**: Cancellable subscription escrow never leaves the vault, and only the free reserve can move to the custodian. Priced redemption liabilities (`committed`) and what wind-down rounds owe (`wind_down_owed`) may exceed the liquid reserve; the shortfall is reported as `uncovered`, not refused. Here $`\text{held}`$ is the vault's balance of the settlement asset.
- **Mathematical Statement**:
  $`\text{liquid\_reserve} = \text{held} - \text{cancellable\_escrow}`$

  $`\text{free\_reserve} = \max(\text{liquid\_reserve} - \text{committed} - \text{wind\_down\_owed}, 0)`$

  $`\text{uncovered} = \max(\text{committed} + \text{wind\_down\_owed} - \text{liquid\_reserve}, 0)`$
- **Testable Property**: `deploy_to_custodian(assets)` is refused with `ReserveCommittedToExits` when $`\text{assets} > \text{free\_reserve}`$, so after every operation $`\text{held} \ge \text{cancellable\_escrow}`$, unless the asset's issuer takes from the vault's balance. While $`\text{uncovered} > 0`$, the free reserve is zero and nothing leaves for the custodian.
- **Enforcement**: `deploy_to_custodian` is the only outbound path to the custodian, and it moves at most the free reserve.
- **When the vault holds less than it owes**: the asset's issuer can claw back part of the vault's balance. The kit cannot stop that. The vault then pays in this order and refuses the rest by name until it is funded:
  1. Escrow a depositor can still cancel is paid first. `cancel_deposit` pays from the vault's whole balance when that balance covers the deposit's own amount, in any order; otherwise `EscrowNotCovered`. While $`\text{held} < \text{cancellable\_escrow}`$, `request_deposit` is refused with `EscrowNotCovered`, so a new deposit never pays an earlier cancellation.
  2. Priced redemption claims come next. Each pays when the liquid reserve covers its own amount, in any order; otherwise `ClaimNotCovered`.
  3. What wind-down rounds owe sits beside priced claims. A wind-down claim pays when the liquid reserve covers its own amount, in any order; otherwise `ClaimNotCovered`.
  4. A refund of a deposit below one share and a transfer to the custodian come last, only from the free reserve (`ClaimNotCovered`, `ReserveCommittedToExits`).
  5. `uncovered()` shows the gap, $`\text{committed} + \text{wind\_down\_owed} + \text{cancellable\_escrow} - \text{held}`$ when positive. Funding that gap with `fund` lifts the refusals for cancellations, priced claims, wind-down claims and new deposits. A refund of a deposit below one share and a transfer to the custodian also need free reserve, which `uncovered()` does not show.
  6. The vault does not decide who finally bears the loss. Until treasury funds the gap, whoever acts first within a class is paid first. Pricing does not read the balance: an epoch priced during the gap mints its deposits in full, and the loss reaches holders through the NAV.
  7. A freeze of the vault's balance, unlike a clawback, leaves the balance readable. The vault's checks pass, and the asset refuses the transfer with its own error.

### Invariant 2: Notice Period Respected
- **Definition**: An epoch cannot be fulfilled or priced until its standing notice period has fully elapsed.
- **Mathematical Statement**:
  $`\text{priceable\_at} = \text{closed\_at} + \text{notice}`$

  $`\text{fulfill\_epoch}(\text{epoch}) \implies \text{ledger.timestamp} \ge \text{priceable\_at}`$
- **Testable Property**: Invocations of `fulfill_epoch` before `priceable_at` are rejected with `NoticeNotElapsed`. Changing the notice period via `set_notice` applies only to future epochs and never shortens the notice of an already closed epoch.

### Invariant 3: Post-Close Valuation Timing
- **Definition**: An epoch is never priced against a valuation accepted before that epoch closed.
- **Mathematical Statement**:
  $`\text{attested\_at} \ge \text{closed\_at}`$
- **Testable Property**: If the latest oracle attestation timestamp precedes `closed_at`, `fulfill_epoch` is rejected with `AttestationBeforeClose`. A valuation accepted in the exact closing ledger timestamp or later is accepted.
  `attested_at` is the ledger time the oracle accepted the report, stored as `accepted_at`, not a valuation date: the attester submits no time of its own. So "accepted before the close" compares acceptance time. The reporter's `expires_at` can only shorten a report's life: the oracle stores `min(expires_at, attested_at + freshness_duration)`.

### Invariant 4: Covered Claims Always Pay (Exit Guarantee)
- **Definition**: Once an exit is priced and covered by the liquid reserve, its cash payout cannot be blocked by an administrative pause, oracle staleness, or an investor's compliance delisting.
- **Testable Property**: If `liquid_reserve >= assets_owed`, `claim_redeem` succeeds when:
  1. The vault is paused (`paused == true`).
  2. The oracle feed has expired (`is_stale == true`) or the NAV is paused.
  3. The identity verifier refuses the caller: the registry delisted the wallet, or its claims expired or were revoked. A claim that pays zero assets also succeeds: it burns the escrowed shares instead of paying (see below).
  Priced claims are never re-priced, and a cash payout never needs the identity check. A frozen investor's covered claim is held until the freeze is lifted (`VaultError::Frozen`); the cash stays in `committed`. One priced claim pays no cash: a redemption priced at zero assets gives its escrowed shares back when the holder may receive them. When the holder may not (the identity verifier answers that the holder is delisted, or the move back fails, as when a compliance module refuses it), and always in a wind-down, the claim burns the shares instead and publishes `RedeemClaimed` with zero assets, so the request still settles (`a_zero_asset_redemption_the_holder_cannot_take_back_burns_and_settles`, `a_worthless_exit_the_compliance_rules_refuse_to_return_burns`, `a_delisted_holders_worthless_redemption_burns_in_a_wind_down`). From the verifier, only an answer burns. The vault takes two verifier errors as the answer "not eligible": `RWAError::IdentityVerificationFailed` (304), the standard refusal, and `IRSError::IdentityNotFound` (321), which OpenZeppelin's verifier returns for an address with no identity in its registry, as after off-boarding (`a_worthless_exit_burns_for_a_holder_with_no_identity`). Any other verifier result is a failure: the claim fails with `VerifierFailed`; nothing moves and the request stays open for a retry (`a_worthless_exit_waits_while_the_verifier_cannot_answer`, `a_worthless_exit_waits_while_the_verifier_fails_with_any_other_code`). Compliance modules refuse by panicking, so a module that fails cannot be told from one that refuses: its failure burns the shares too (`a_worthless_exit_burns_like_a_refusal_when_the_compliance_rules_fail`). The vault takes both codes at their word. The kit's verifier never uses them for a fault: it fails with `Unavailable` (10002) when a contract it depends on fails or no issuer can answer (no topic is required, or a required topic has no trusted issuer). A verifier from outside the kit may not draw that line: OpenZeppelin's default verifier reports a claim issuer that fails as 304, and contract error codes are not scoped to one contract, so under such a verifier a fault burns a zero-asset claim. The loss is under one asset unit and needs the holder's own signed claim.

### Invariant 5: Exit Rights Never Gated or Pausable
- **Definition**: Investors cannot be trapped in the vault by a vault pause.
- **Testable Property**: When the vault is paused (`paused == true`):
  - `request_deposit` is refused by `#[when_not_paused]` (`PausableError::EnforcedPause`).
  - `request_redeem` succeeds and locks shares into escrow.
  - `claim_redeem` and `claim_deposit` remain open.
  - `cancel_redeem` remains open. Outside a wind-down, a delisted holder, one the compliance rules refuse, or one the identity verifier fails on (`VerifierFailed`), exits through the cash claim instead; in a wind-down the escrow is surrendered. A frozen holder is held (Invariant 6).
  - `cancel_deposit` and `cancel_redeem` stay open for a sealed epoch while the vault is paused, because a paused vault cannot price it (Invariant 6).

### Invariant 6: Single-Step Atomic Cancellation
- **Definition**: Cancellation is all-or-nothing, and it is open exactly while the vault could not price the epoch now. Three rules decide it:
  1. A readable price closes cancellation, even while the notice still runs. A price is readable when the feed answers that it is valid, its report was accepted at or after the epoch closed, and it answers a share price above zero. A feed that fails to answer any of these has no readable price.
  2. If the vault can no longer price the epoch — the report expires, the NAV is paused, the vault is paused, or the feed fails to answer or prices at zero or less — cancellation opens again. That is the way out, so escrow is never stuck behind a stalled feed. An investor cannot cause the reopening; only a lapsed attester, a raised NAV pause, a paused vault or a broken feed installed by governance can.
  3. The epoch is priced at the latest valid report at fulfil time that was accepted at or after the close — not necessarily the report that first closed the window.
- **Testable Property**:
  - While an epoch is `Open`, or `Pending` with no readable price or with the vault paused, `cancel_deposit` and `cancel_redeem` return 100% of the escrow, unless an issuer clawback leaves the balance below the deposit (`EscrowNotCovered`, see Invariant 1).
  - A readable price refuses cancellation with `PriceAvailable`, even before `priceable_at`; once that report expires, cancellation works again (`cancellation_reopens_when_the_price_that_closed_it_expires`).
  - Pausing the vault reopens cancellation; unpausing closes it again while the price is still readable (`a_paused_vault_reopens_cancellation_of_an_epoch_it_could_price`).
  - Outside a wind-down, `cancel_redeem` refuses a delisted holder (`NotAllowlisted`), a holder the identity verifier fails on (`VerifierFailed`) and a move the compliance rules refuse (`HolderNotEligible`); the request stays pending and the cash claim remains open. It holds a frozen holder (`Frozen`): the request stays pending, and its cash claim is held too until the freeze is lifted. Neither the share token's transfer pause nor the vault's own allowlist place stops a cancellation (`a_token_pause_stops_trading_but_not_a_share_return`, `a_delisted_vault_still_returns_escrowed_shares`).
  - In an active wind-down, `cancel_redeem` never returns shares: the escrow joins the holder's wind-down entitlement (`RedemptionSurrendered`), whether the holder is allowlisted or not. A frozen holder's escrow stays until the freeze is lifted.
  - Once fulfilled, cancellation is refused with `AlreadyPriced`.
- **Operating note**: keep `freshness_duration` longer than the notice, so a normal epoch's price does not lapse and reopen the window on its own.

### Invariant 7: Directional Rounding & Non-Creation of Value
- **Definition**: Arithmetic conversions round in the vault's favor, preventing arbitrage and value creation from rounding residue.
- **Mathematical Statement**:
  $`\text{assets\_to\_shares}(a) = \lfloor (a \cdot \text{SCALE}) / \text{NAV} \rfloor`$

  $`\text{shares\_to\_assets}(s) = \lfloor (s \cdot \text{NAV}) / \text{SCALE} \rfloor`$

  $`\text{assets\_to\_shares}(\text{shares\_to\_assets}(s)) \le s`$
- **Testable Property**: For all values of $`a, s \in [1, 10^{30}]`$ and $`\text{NAV} \in [\text{min\_answer}, \text{max\_answer}]`$, a round-trip conversion never creates value. Remainder satisfies:
  $`(a \cdot \text{SCALE}) - (s \cdot \text{NAV}) < \text{NAV}`$
- **Settlement**: pricing records what each epoch promised (`shares_promised`, `assets_promised`, see `get_epoch_settlement`). Claims floor one by one, so together they pay at most that. Each side of a priced epoch releases its remainder once that side's last request settles: the share remainder leaves `pending_mint_shares` when the last deposit settles, and the cash remainder leaves `committed` when the last redemption settles. Each side has its own flag (`shares_reconciled`, `cash_reconciled`), so neither remainder is released twice. Setting a flag publishes that side's event once, zero included: `EpochSharesReconciled { epoch, share_dust }` and `EpochCashReconciled { epoch, cash_dust }`. Once both are set, `EpochReconciled { epoch }` follows, once, with no amounts. The cash stays in the reserve, owed to nobody, and reaches every holder through the NAV. A running total that would go below zero fails with `AccountingMismatch` (6070) instead of clamping. A deposit refunded after pricing (worth less than one share base unit) leaves the priced epoch's `total_deposited` as `EpochFulfilled` published it; only a cancellation still open for the epoch lowers it.
- **A request that can never settle** keeps its own side of the epoch open, not the other side. A priced deposit whose mint to the holder a compliance module refuses (`a_refused_mint_keeps_a_priced_deposit_epoch_open`) is not rounding dust: the mint reverts, so that deposit's whole share entitlement stays in `pending_mint_shares`, on top of the epoch's share remainder, until the mint is allowed. A priced deposit worth shares whose claim the identity verifier fails on waits the same way, outside a wind-down, until the verifier answers (`a_verifier_fault_holds_a_priced_deposit_claim_open`). The epoch's cash remainder still leaves `committed` once its redemptions settle. A zero-asset redemption settles once the verifier answers, since its claim then returns or burns the shares; while the verifier fails, the claim fails with `VerifierFailed` and the request stays open.
- **A deposit worth less than one share base unit** mints nothing and is refunded at claim, from the free reserve (`a_deposit_below_one_share_is_refunded_at_claim`). Pricing moves the epoch's whole deposit into the reserve and records no refund, so `deploy_to_custodian` or a wind-down round can spend that cash first; the claim then fails with `ClaimNotCovered` until the free reserve covers it again (`a_dust_refund_never_takes_committed_money`, `a_zero_share_refund_is_refused_once_a_round_has_taken_the_reserve`). The refund never waits on its own epoch's cash remainder past that epoch's last redemption, which releases it (`a_zero_share_refund_is_paid_once_its_epochs_redemptions_settle`). This is accepted: pricing sees only the epoch's totals, so reserving these refunds would mean visiting every request, and each is worth less than one share base unit.

**Settlement and upgrades.** The settlement record counts a request only from the moment it exists. A vault upgraded in place to this version while any request is open would under-count its open epochs: claims in epochs priced before the upgrade would revert, and a mixed epoch could reconcile early. This version is therefore deployed fresh: an earlier vault is not upgraded to it in place.

**The share token and upgrades.** A share token deployed on OpenZeppelin 0.7.2 must not be upgraded in place to this version either. 0.7.2 kept the share supply in the token's instance; this version keeps it in its own persistent entry, so the new code would read a supply of zero. A deployment built on 0.7.2 is redeployed.

### Invariant 8: Bounded Governance Timelocks
- **Definition**: Upgrades and wind-downs cannot execute without advance notice, and delays cannot be set to invalid boundaries.
- **Testable Property**:
  - Upgrade delay $`\in [7 \text{ days}, 90 \text{ days}]`$ and $`\text{delay} \ge \text{notice}`$, checked when a delay change is proposed and again when it applies.
  - Wind-down delay $`\in [7 \text{ days}, 90 \text{ days}]`$ (`WindDownDelayTooShort`, `WindDownDelayTooLong`); 7 days when none was set.
  - The vault takes no deposit, redemption, seal or pricing, and proposes no wind-down, until its one-time setup closes (`SetupOpen`). `finish_setup` refuses with `SetupIncomplete` until the share token and the oracle report this vault with their own setup closed, the vault is the token's only `manager`, the token has no shares outstanding, the vault passes the token's identity check, the token's verifier reports the identity stack ready for this vault under governance (`identity_ready`), the token has not frozen the vault's address, the token is bound to its compliance contract, and governance is that contract's admin (`compliance_governed`). It also needs the asset to have the token's decimals, four different addresses for the asset, the token, the oracle and the vault, an oracle that answers `state()` and `freshness_duration()`, a custodian other than the vault, and the vault's own books empty: the first epoch, with no deposit or redemption booked in it, nothing committed, and no shares owed or to burn. A compliance contract that answers `vault()` and `setup_open()` must report this vault with its own setup closed; one that does not answer them is an external module and is accepted if governance is its admin. Shares minted before setup closes would redeem against depositors' money, and a request booked before setup would be paid from it, so both the token supply and the vault's books must be empty. It refuses with `AdminTransferPending` while an admin hand-over offered during setup is pending. Setup never reopens (`SetupClosed`).
  - After setup, the vault's custodian, role grants, revoking `manager`, admin hand-overs and lowering the notice or the wind-down delay go through the queue; a direct call is refused with `UseTimelock`. Raising the notice or the wind-down delay, the deposit cap, `pause`/`unpause` and revoking any other role stay instant. A `Notice` or `WindDownDelay` change is checked against its bounds when proposed and again when it applies.
  - Minimum epoch duration $`\in [1 \text{ day}, 30 \text{ days}]`$ (`InvalidAmount`); `None` until governance sets one, so only the manager seals. Set directly during setup; afterwards both raising and lowering it go through the queue, unlike the notice and wind-down delay, where raising stays instant. Once set, it stays within bounds and cannot be cleared back to `None`: manager-only sealing cannot return.
  - Every change waits in the queue (`propose_change` → `apply_change`). Applying before its eta reverts with `ChangeNotReady`.
  - A change whose delay is shorter than the notice standing at apply time reverts with `UpgradeDelayBelowNotice`.
  - Time spent paused does not count. Applying while paused is refused.
  - Nothing is proposed or applied during an active wind-down, and no admin hand-over is accepted (`WindDownActive`). The exceptions are a grant of the share token's `compliance` role, removing a compliance module, removing a claim topic or a trusted issuer from the topics contract, and removing a protocol address from the identity verifier; each still waits the normal delay. The identity registry lets no change through.
  - One code change (upgrade or upgrade delay) waits at a time (`UpgradeProposalExists`).
  - Renouncing admin is permanently refused (`AdminRequired`).
  - Once its one-time setup closes, the share token's upgrades, grants, `manager` revocations, admin hand-overs and compliance or verifier swaps wait on the vault's clock under the same rules; a direct call is refused with `UseTimelock`. Revoking `compliance` stays instant, granting it also lands during a wind-down, and the last holder cannot renounce (`LastComplianceHolder`).
  - A compliance swap needs a contract that lists the token in `linked_tokens`; one that answers `vault()` and `setup_open()` must also name the token's vault with its own setup finished (`ComplianceNotBound`). As at `finish_setup`, one that does not answer them is an external module and is accepted. A verifier swap needs a verifier whose `verify_identity` accepts the vault's address (`VerifierRefusesVault`). Both are checked when the change is proposed and again when it applies, and a contract that does not answer `linked_tokens` or `verify_identity` fails the check.
  - Once its one-time setup closes, the oracle's upgrades, grants, admin hand-overs and every config change except a shorter `freshness_duration` wait on the vault's clock under the same rules; a direct call is refused with `UseTimelock`. Revoking `attester` or `guardian`, the NAV pause and `clear_latest` stay instant. After a clear, the next report waits from the clear: `cooldown_secs` if it stays within the caps of the cleared price (`CooldownActive`), and otherwise the delay as it stands when the report is attested (`ClearDelayActive`).
  - Once its one-time setup closes, the compliance contract's module changes, token bindings and admin hand-overs wait on the vault's clock under the same rules; a direct call is refused with `UseTimelock`.
  - So do the identity contracts' changes once each one's setup closes: required topics, trusted issuers and the trusted issuer code (topics contract); the identity code, the verifier and the compliance authority (registry); protocol addresses, the registry and the topics contract read (verifier); and each admin hand-over. Delisting, vetoing and lifting a veto on the registry stay instant.

### Invariant 9: Wind-Down Pro-Rata Solvency
- **Definition**: In an active wind-down, total round payouts across all share claims can never exceed the capital the rounds have credited.
- **Mathematical Statement**: with $`D`$ the assets all rounds credited and $`S`$ the snapshot,
  $`\text{payout}_i = \lfloor e_i \cdot D / S \rfloor`$ and $`\sum_i \text{payout}_i \le D`$.
- **Testable Property**: In any distribution round with arbitrary share distributions and rounding remainders, the vault remains solvent for the last claimant. A round credits the whole free reserve at any price the oracle allows: the vault records assets credited, not a rate per share, so a round never rounds to zero while the pot holds one unit (`a_round_of_one_unit_at_the_lowest_price_still_credits_it`). Once every holder has claimed, `wind_down_owed` keeps less than one asset base unit per holder (`at_the_lowest_price_holders_collect_the_reserve_less_a_unit_each`). Active wind-down is strictly irreversible.
- `wind_down_claimable` and `claim_wind_down` compute the payout with one function and fail alike (`the_claimable_view_and_the_claim_fail_alike_at_the_overflow_edge`). Only the claim checks cover: it fails with `ClaimNotCovered` while the liquid reserve is short of the payout (`a_round_claim_waits_rather_than_spend_deposit_escrow`).
- The vault's own address is refused with `NoEntitlement`, since the shares it holds are escrow (`the_vault_cannot_claim_against_its_own_escrowed_shares`).
- A proposal already stops new deposits (`WindDownAlreadyProposed`); exits, pricing and treasury go on until it activates, and cancelling the proposal reopens deposits.
- An escrowed redemption cancelled during the wind-down counts toward the holder's entitlement, and so does a priced deposit a delisted holder claims. Credited before the first round, those shares count in its supply snapshot (`a_credit_before_the_first_round_leaves_every_holder_their_share`).
- During an active wind-down, a priced redemption whose claim pays nothing burns its escrowed shares instead of returning them, because the snapshot left them out (`a_redemption_that_pays_nothing_returns_no_shares_in_a_wind_down`).
- The share token refuses a plain transfer into the vault, so the snapshot counts holders' shares only (`shares_sent_to_the_vault_are_refused_so_the_snapshot_counts_holders_only`). Shares sent to a vault before its token was upgraded to carry this refusal stay in the snapshot, with no one able to claim their slice.
- Each payout floors per holder. Once every holder whose shares were all surrendered has claimed, `wind_down_owed` keeps less than one unit per such holder, plus whatever value the snapshot counted in shares that never actually minted (for example `pending_mint_shares` from an epoch that promised more shares than it later minted). That remainder is not released: a later round lets each holder's floor catch up and needs it (`a_later_round_needs_the_units_an_earlier_round_left_in_owed`, `owed_stays_below_the_holder_count_once_every_share_is_surrendered`).
- A frozen holder's slice stays in `wind_down_owed` until the freeze lifts, and lifting it needs a holder of the share token's `compliance` role. So the claim depends on a live compliance holder: the last one cannot renounce, a grant of the role passes the token's timelock during a wind-down after the normal delay, and a deployment keeps a backup holder granted during setup (§4) (`a_frozen_holder_is_paid_once_a_compliance_holder_granted_in_the_wind_down_lifts_the_freeze`).

### Invariant 10: Compliance Modules Never Stop an Exit
- **Definition**: Once the kit's compliance contract is bound to its vault, no compliance module's refusal, and no failure the host can catch, stops a move into the vault, a mint to the vault or a burn. Those are the moves an exit makes: a redemption request's escrow, a delisted holder's conversion into a cash exit, a claim's burn of the escrow, a wind-down surrender and a wind-down payout.
- **Testable Property**:
  - The compliance contract still calls every module registered on the hook, so modules that keep counters see the move. It calls each one with `try_` and ignores a refusal or a failure on any move whose receiver is the bound vault (every `TransferKind`), on a mint to the vault and on every burn (`a_refusing_module_does_not_stop_a_move_into_the_vault`, `a_refusing_module_does_not_stop_a_mint_to_the_vault`, `a_refusing_module_does_not_stop_a_burn`).
  - A module that refuses an ignored move has its own changes for that move rolled back; the modules after it still run (`a_counting_module_sees_moves_into_the_vault`). No event records the ignored refusal.
  - Every other move runs all modules, and a refusal stops it: a mint to a holder at a share claim, a share return to a holder (`Forced`), a transfer between holders and a legal transfer (`a_refusing_module_still_stops_a_move_to_a_holder`, `a_refusing_module_still_stops_a_mint_to_a_holder`, `a_module_refusing_returns_still_blocks_a_cancellation`). Before a vault is bound, every move stops at a refusal (`a_refusing_module_stops_every_move_before_a_vault_is_bound`).
  - From the vault's side, a module that refuses burns or the conversion's mint blocks no claim (`a_module_refusing_burns_does_not_block_a_redemption_claim`, `a_module_refusing_mints_does_not_block_a_conversion_to_an_exit`, `a_module_refusing_burns_does_not_block_a_wind_down_claim`).
  - `try_` cannot catch a module that runs the transaction out of budget or another resource limit, or that hits another error the host does not recover from, such as touching a ledger entry outside the footprint. Such a module still stops the move. The defense is removing it, which lands through the timelock even during a wind-down (`a_module_still_comes_off_through_the_timelock_in_a_wind_down`).
  - The rule ignores every burn because only the token's `manager` burns and `finish_setup` requires the vault to hold that role alone. A second `manager` granted after setup (timelocked; `health().sole_token_manager` shows it), or another token bound to the same compliance contract (timelocked), would also skip refusals on its burns and its moves into the vault.
  - The rule lives in the kit's compliance contract. A compliance contract from outside the kit has no exit rule.

---

## 2. Deploy-Time Parameters & Runtime Configuration

Deploying the Strata Vault Kit involves nine contracts configured via `environments.toml`, the SEP-40 feed among them, plus the investor identity Wasm, which is uploaded once and deployed by the registry for each investor. Parameters are split into immutable deploy-time constructor arguments and governance-tunable runtime settings.

### Deploy-Time Parameters (`constructor_args`)

Each authority below is an account: one key on the kit's local and testnet deploys, an address the owner supplies on mainnet. It is meant to be a native Stellar multisig; `npm run multisig` sets one up and checks it, and the mainnet deploy refuses unless guardian, treasury, attester, compliance and compliance-backup pass.

| Contract | Parameter | Type / Units | Meaning & Constraints | Where Set |
|---|---|---|---|---|
| **`compliance`** | `admin` | `Address` | Administrator of modules and token bindings (Governance; `finish_setup` checks it) | `compliance.constructor_args` |
| **`claim_topics`** | `admin` | `Address` | Administrator of the required topics and trusted issuers (Governance; `finish_setup` checks it) | `claim_topics.constructor_args` |
| **`claim_topics`** | `issuer_wasm` | `BytesN<32>` | Hash of the kit claim issuer's Wasm. Only a contract running this code can be a trusted issuer (`NotKitIssuer`) | `claim_topics.constructor_args` |
| **`identity_registry`** | `admin` | `Address` | Administrator: binds the vault and the verifier, proposes changes (Governance; `finish_setup` checks it) | `identity_registry.constructor_args` |
| **`identity_registry`** | `compliance` | `Address` | Compliance authority: lists, delists and vetoes wallets, lifts a veto | `identity_registry.constructor_args` |
| **`identity_registry`** | `identity_wasm` | `BytesN<32>` | Hash of the uploaded investor identity Wasm, which `onboard` deploys and `attach` requires (`NotKitIdentity`) | `identity_registry.constructor_args` |
| **`identity_verifier`** | `admin` | `Address` | Administrator: names protocol addresses and the contracts read (Governance; `finish_setup` checks it) | `identity_verifier.constructor_args` |
| **`identity_verifier`** | `registry` | `Address` | The identity registry | `identity_verifier.constructor_args` |
| **`identity_verifier`** | `topics` | `Address` | The claim topics contract | `identity_verifier.constructor_args` |
| **`claim_issuer`** | `owner` | `Address` | The KYC provider. Owns the issuer for good: allows keys, revokes and invalidates claims. One per provider, outside the kit's governance | `claim_issuer.constructor_args` |
| **`investor_identity`** | `owner` | `Address` | The investor's wallet. The registry passes it when it deploys an identity; the scaffold deploys one only to upload the Wasm and generate the client | `investor_identity.constructor_args` |
| **`share_token`** | `name` | `String` | Human-readable token name (e.g. `"Strata Vault USDC"`) | `share_token.constructor_args` |
| **`share_token`** | `symbol` | `String` | Token ticker symbol (e.g. `"bvUSDC"`) | `share_token.constructor_args` |
| **`share_token`** | `admin` | `Address` | Token administrative account (Governance) | `share_token.constructor_args` |
| **`share_token`** | `compliance_authority` | `Address` | Compliance account; receives the `compliance` role for freezes, plus legal transfers and recovery with governance's co-signature. The vault's `manager` role is granted after deploy | `share_token.constructor_args` |
| **`share_token`** | `compliance` | `Address` | Address of deployed `compliance` contract | `share_token.constructor_args` |
| **`share_token`** | `identity_verifier` | `Address` | Address of deployed `identity_verifier` contract | `share_token.constructor_args` |
| **`nav_oracle`** | `admin` | `Address` | Oracle admin account (Governance) | `nav_oracle.constructor_args` |
| **`nav_oracle`** | `attester` | `Address` | Authorized reporter account for NAV attestations | `nav_oracle.constructor_args` |
| **`nav_oracle`** | `guardian` | `Address` | Guardian account authorized to pause the NAV | `nav_oracle.constructor_args` |
| **`nav_oracle`** | `config.freshness_duration` | `u64` (seconds) | Validity window of an attestation before it is stale; from 1 s to 35 days (`MAX_FRESHNESS_SECS`) | `nav_oracle.constructor_args` |
| **`nav_oracle`** | `config.cooldown_secs` | `u64` (seconds) | Minimum time between consecutive attestations. At least 1 s (`MIN_COOLDOWN_SECS`), so at most one report per ledger. At most `freshness_duration`, so a new report can always replace the last one before the freshness window ends. The 1 s floor is all the contract enforces, and it suits tests only: each cooldown lets one more capped move land, so a deployment sets `cooldown_secs` no shorter than the time its guardian or governance needs to notice a bad report and pause the NAV | `nav_oracle.constructor_args` |
| **`nav_oracle`** | `config.max_up_bps` | `u32` (basis points) | Largest upward move per attestation, 1 to 10,000 | `nav_oracle.constructor_args` |
| **`nav_oracle`** | `config.max_down_bps` | `u32` (basis points) | Largest downward move per attestation, 1 to 10,000; 10,000 lets a loss of any size land at once | `nav_oracle.constructor_args` |
| **`nav_oracle`** | `config.min_answer` | `i128` (14 decimals) | Absolute floor price per share, at least `MIN_ANSWER` ($`10^{8}`$, a millionth of an asset unit per share). An oracle upgraded in place with a stored `min_answer` below the floor keeps it; even its instant `set_config` (a shorter freshness window) is refused until a timelocked `Config` change raises it to the floor | `nav_oracle.constructor_args` |
| **`nav_oracle`** | `config.max_answer` | `i128` (14 decimals) | Absolute ceiling price per share ($`\ge \text{min\_answer}`$, $`\le 10^{6} \times 10^{14}`$, `MAX_ANSWER`) | `nav_oracle.constructor_args` |
| **`async_vault`** | `asset` | `Address` | Settlement asset SAC contract address (e.g. USDC). Must have the share token's 7 decimals: `finish_setup` refuses with `SetupIncomplete` otherwise (`health().decimals_match`). Every classic Stellar asset has 7; a Soroban token with other decimals needs a fork of the share token | `async_vault.constructor_args` |
| **`async_vault`** | `share_token` | `Address` | Deployed share token contract address | `async_vault.constructor_args` |
| **`async_vault`** | `oracle` | `Address` | Deployed NAV oracle contract address | `async_vault.constructor_args` |
| **`async_vault`** | `roles.governance` | `Address` | Governance authority account | `async_vault.constructor_args` |
| **`async_vault`** | `roles.treasury` | `Address` | Treasury authority account | `async_vault.constructor_args` |
| **`async_vault`** | `roles.guardian` | `Address` | Guardian authority account | `async_vault.constructor_args` |
| **`async_vault`** | `roles.manager` | `Address` | Account that gets the vault's `manager` role (closes epochs); a role, not one of the five authorities | `async_vault.constructor_args` |
| **`async_vault`** | `roles.compliance` | `Address` | Compliance authority account | `async_vault.constructor_args` |
| **`async_vault`** | `roles.attester` | `Address` | Attestation authority. Not read: nothing checks that it matches the oracle's attester | `async_vault.constructor_args` |
| **`sep40_feed`** | `vault` | `Address` | The vault this feed quotes. Must answer `VaultView` (`asset`, `share_token`, `oracle`, `wind_down`, `governance`) and `timelock_clock`, or the constructor refuses it (`NotAVault`). The feed has no admin parameter: its upgrades are signed by the vault's current `governance()` | `sep40_feed.constructor_args` |

The share token's decimals are fixed at 7 in its constructor; they are not a parameter.

#### Role Separation Checked at Construction
The `async_vault` constructor refuses these four pairs of equal addresses and compares no other:
- `treasury != guardian`
- `treasury != governance`
- `compliance != governance`
- `compliance != treasury`

---

### Runtime Parameters (Governance-Tunable)

| Parameter | Method | Authority | Constraints & Defaults |
|---|---|---|---|
| **Standing Notice** | `set_notice(secs: u64)`; after setup, lowering goes through `propose_change(Notice(secs))` → `apply_change(id)` | Governance | Notice wait before pricing. Default: `0`. Must satisfy $`\text{secs} \le \text{upgrade\_delay}`$ and $`\text{secs} \le 30 \text{ days}`$ (`MAX_NOTICE_SECS`), checked again when a `Notice` change applies. Raising is instant. |
| **Custodian Address** | `set_custodian(custodian: Address)` during setup; afterwards `propose_change(Custodian(address))` → `apply_change(id)` | Governance | Recipient address for off-chain capital deployment. Required before `finish_setup` and `deploy_to_custodian`. Never the vault itself (`InvalidCustodian`), checked when it is set, proposed and applied. The deploy sets it before setup closes. |
| **Deposit Cap** | `set_deposit_cap(cap: Option<i128>)` | Governance | Maximum capacity for deposited capital (see **Supply and Capital Figures**). `None` = unbounded. Refuses negative cap. Instant both ways, also after setup. The cap is vault-wide; there is no cap per investor. |
| **Wind-Down Delay** | `set_wind_down_delay(secs: u64)`; after setup, lowering goes through `propose_change(WindDownDelay(secs))` → `apply_change(id)` | Governance | Minimum notice before wind-down activation. Default and minimum 7 days (`MIN_WIND_DOWN_DELAY`), maximum 90 days (`MAX_WIND_DOWN_DELAY`). Raising is instant. |
| **Minimum Epoch Duration** | `set_min_epoch_duration(secs: u64)` during setup; afterwards `propose_change(MinEpochDuration(secs))` → `apply_change(id)` | Governance | How long the open epoch must stay open before anyone may seal it. From 1 day (`MIN_EPOCH_DURATION_FLOOR`) to 30 days (`MIN_EPOCH_DURATION_CEILING`), checked again when a `MinEpochDuration` change applies (`InvalidAmount`). Default `None`: only the manager seals until governance sets one. After setup, both raising and lowering go through the timelock. |
| **Upgrade Delay** | `propose_change(UpgradeDelay(secs))` → `apply_change(id)` | Governance | Timelock delay for wasm upgrades. Must be $`\ge 7 \text{ days}`$, $`\le 90 \text{ days}`$, and $`\ge \text{notice}`$. |
| **Oracle Configuration** | `set_config(config: OracleConfig)`; after setup, `propose_change(Config(config))` → `apply_change(id)` | Governance | Updates oracle parameters within the constructor's bounds. `set_config` is instant during the oracle's setup. After it, `set_config` is instant only for a shorter `freshness_duration`: later reports go stale sooner, and no value moves. Every other change, tighter limits included, goes through `propose_change(Config(config))` → `apply_change(id)`, and the bounds are checked again when it applies. A tighter fall cap or a longer cooldown can hold the price above a real loss, and a narrower band can stop pricing. Applying a `Config` change sets every field, freshness included; to keep a cut made after the proposal, cancel the queued change and propose again. |
| **Oracle Feed** | `propose_change(Oracle(address))` → `apply_change(id)` | Governance | Waits for the timelock. The new feed must name this vault through `vault()` with its own setup finished, and must answer `state()` and `freshness_duration()`, at proposal and again at apply (`FeedNotBound`). The next fulfilment prices from it, including an epoch sealed before the swap. |

### Transfer Modes

The SCF Tranche 2 admin panel lists allowlist management, pause, and transfer modes: disabled, or allowed when both sides are allowlisted. The kit already has both modes, so it adds no separate transfer-mode setting. "Allowlisted" here means verified: the identity verifier passes the address (design doc [§8.6](./strata-product-and-architecture.md#86-identity-and-compliance)).

- **Allowed when both sides are allowlisted** is the default and is always on. The share token's `transfer`, `transfer_from` and `batch_transfer` refuse a move unless the sender and the receiver both pass the identity verifier (`IdentityVerificationFailed`) and neither address is frozen (`AddressFrozen`); `transfer_from` also refuses a frozen spender. The token runs these checks itself, whatever the compliance contract answers. The kit's compliance contract registers no modules, so its `transferred` hook accepts any pair. That leaves the decision to the token's own checks; it does not open transfers (`rules_with_no_modules_accept_any_pair_yet_the_token_still_checks_both_sides`). A module can only refuse more moves, and after setup adding one waits for the timelock.
- **Disabled** is the share token's pause. Only the token admin (governance) can call `pause` and `unpause`; anyone else is refused with `AdminRequired`, and the guardian has no role on the token. Both calls take effect at once, before and after setup: they do not go through the timelock. While the token is paused, `transfer`, `transfer_from` and `batch_transfer` are refused with `EnforcedPause` (`the_token_admin_pauses_transfers_at_once_after_setup`).
- **Exits stay open in either mode.** Both modes apply only to transfers between holders. The vault moves shares with `mint`, `burn` and `forced_transfer`, which ignore the pause, and `legal_transfer` ignores it too. While the token is paused, deposit and redemption requests (the redemption escrows shares with `forced_transfer`), cancellations of both, deposit claims (mint) and redemption claims (burn and cash payout) all go through (`a_token_pause_leaves_deposits_exits_and_cancellations_open`, `a_token_pause_stops_trading_but_not_a_share_return`, `a_token_pause_does_not_hold_a_redemption_in_a_wind_down`, `a_token_pause_does_not_stop_a_mint`). A delisted holder still exits in cash (Invariant 4); only a freeze holds an exit, as below. `burn` is the RWA extension's manager-only call, with the vault as the token's sole `manager`; the token has no `burn_from`, so no holder can burn their own shares.
- **Freezes and the pauses.** A freeze is per holder and set by the compliance authority. It stops that holder's transfers, including spending an allowance on another holder's shares: `transfer_from` refuses a frozen spender with `AddressFrozen`. A partial freeze of the spender's own balance does not stop it (`a_frozen_spender_cannot_spend_an_allowance`). A freeze also holds what the vault owes the holder until it is lifted (see the [compliance matrix](./COMPLIANCE_MATRIX.md)). The token pause is global and set by governance. It stops every transfer between holders and nothing else. The vault's own pause (the guardian pauses, governance unpauses) is a separate control. It stops deposit requests, pricing and applying queued changes, not transfers.

### Health View

`health()` returns one flag per check. A deployment is ready when `setup_open` is false and every other flag is true. `health()` leaves out three `finish_setup` checks: that the share token has no shares outstanding, which stops being true at the vault's first claim, that the vault's own books are empty, which stops being true at its first request, and that no admin hand-over offered during setup is pending (`AdminTransferPending`). If `finish_setup` refuses with `SetupIncomplete` while every field from `token_bound` to `feed_answers` is true, there are two possible causes. Shares were minted before setup: the token's `total_supply()` shows them. Or the vault's books are not empty: `current_epoch()` is past 1, `get_epoch(1)` shows a deposit or redemption booked, or `committed()`, `pending_mint_shares()` or `pending_burn_shares()` is not zero.

| Field | True when |
|---|---|
| `setup_open` | `finish_setup` has not run yet. While true, admin changes are instant and requests and epochs are refused. |
| `token_bound` | The share token names this vault through `vault()` and its own setup is finished. |
| `oracle_bound` | The oracle names this vault through `vault()` and its own setup is finished. |
| `sole_token_manager` | This vault is the share token's only `manager`. |
| `allowlisted` | This vault passes the share token's identity verifier. The token checks the vault as the receiver of a redemption request and of a delisted holder's conversion, which mints the shares into the vault's own escrow; returning shares does not need it. The kit's verifier always passes its bound vault, a protocol address it cannot remove, so with it this flag stays true. |
| `identity_ready` | The token's verifier answers `ready_for(vault, governance)` with true. For the kit's verifier: governance is admin of the verifier, the registry and the topics contract; all three are bound to this vault with their setup finished; at least one topic is required and each has a trusted issuer; the vault is a protocol address; and the registry asks this verifier about claims. False when any read fails. |
| `vault_unfrozen` | The share token has not frozen this vault's address. The vault's own share moves ignore an address freeze except a mint, so a frozen vault would stop conversions; the token never freezes its bound vault and `finish_setup` refuses a frozen one. |
| `compliance_bound` | The share token is in its compliance contract's `linked_tokens`, and a compliance contract that answers `vault()` and `setup_open()` names this vault with its own setup finished. One that does not answer them is an external module and passes; its own module changes are a trust assumption. |
| `compliance_governed` | The token's compliance contract answers `get_admin` with governance. Only the kit's compliance contract carries the exit rule; an outside one passes only when governance administers it. |
| `decimals_match` | The asset's `decimals()` equals the share token's. Pricing converts base units at the attested price, so a mismatch would put every deposit and exit off by a power of ten. |
| `addresses_distinct` | The asset, the share token, the oracle and the vault are four different addresses. |
| `custodian_set` | A custodian is set, and it is not the vault itself. |
| `feed_answers` | The oracle answers `state()` and `freshness_duration()`. A new feed with no report passes. `oracle_bound` cannot tell a feed from another contract bound to this vault, such as the compliance contract. |
| `feed_valid` | The oracle reports `Valid`: a report exists, it has not expired, it is in band and the NAV is not paused. |
| `freshness_covers_notice` | The oracle's `freshness_duration` is at least the vault's notice. |
| `min_epoch_duration_set` | A minimum epoch duration is set. |

`freshness_covers_notice` false means a report can expire before the notice ends. A sealed epoch's cancellation window can then reopen on its own, so set `freshness_duration` above the notice. `feed_valid` false right after a deploy is normal until the first attestation. `min_epoch_duration_set` false means only the manager can seal the open epoch; see [When the Manager or the Attester Stops](#when-the-manager-or-the-attester-stops).

### Supply and Capital Figures

- `total_economic_supply()` counts share base units held outside the vault plus those priced for deposits and not yet minted: the token's `total_supply()`, less the vault's own share balance, plus `pending_mint_shares()`. It leaves out every share in the vault's escrow. That includes the shares of a redemption that is not priced yet: the next price still applies to them, and a cancellation can return them (`economic_supply_excludes_shares_locked_in_redemption_escrow`). The first wind-down round's supply snapshot counts those shares, so the two figures differ while redemptions wait to be priced.
- Deposited capital, which the deposit cap limits, is the asset the vault holds plus `net_deployed()`, less `committed()`. It counts money in and out, not the vault's value (what the vault and the custodian hold): a deposit request adds what it brings, and a priced redemption takes off what it pays. A gain or a loss at the custodian does not move it, even once funded back. After a gain, the figure is below the vault's value. Once leavers are paid the gain, it can go negative, and the cap then admits more than its own amount (`a_gain_paid_out_to_leavers_leaves_room_above_the_cap`). After a loss, the figure stays above the vault's value, and the cap refuses deposits sooner (`a_loss_at_the_custodian_still_counts_toward_the_cap`).
- `net_deployed()` is what `deploy_to_custodian` sent less what `fund` brought back; it goes negative once more came back than went out. The custodian repays through `fund`. A plain transfer to the vault raises the vault's balance but leaves `net_deployed` as it was, so from then on the same money counts twice in deposited capital and the cap refuses deposits sooner.

### Days and Ledgers

The kit measures time two ways. Durations in seconds read the ledger's close time, so they do not depend on how often ledgers close: the timelock delay, the notice, the freshness window, the cooldown, the wind-down delay and the minimum epoch duration.

Figures counted in ledgers assume a ledger every 5 seconds, 17,280 a day. They are the storage lifetimes in §5 (30 days, renewed once 29 or fewer remain; 90 days for role entries, set by OpenZeppelin), the 7 days a new admin has to accept a hand-over (`ADMIN_ACCEPT_LEDGERS`), the 30 days the extend script asks for, and the 7-day window of the app's activity list.

If the network makes ledgers faster, each ledger-counted figure lasts less on the clock by the same factor; the second-based ones do not change. At 2.5-second ledgers, an entry extended to 30 days lasts 15, so the extend script must run twice as often, and a hand-over must be accepted within 3.5 days.

---

## 3. Role & Authority Matrix

Strata distributes control across five authorities (native Stellar accounts, one key each on the kit's local and testnet deploys and addresses the owner supplies on mainnet; `npm run multisig` turns each into a multisig, and the mainnet deploy refuses unless all but governance are one), two `manager` roles and permissionless public entrypoints. Every privileged function needs exactly one of these authorities or roles, except the share token's `legal_transfer` and `recover_balance`, which need compliance and governance in the same call. Each call asks each account it needs for one signature. An admin entrypoint the kit defines takes no caller argument: the stored admin signs it. Two contracts answer to no authority: a claim issuer to the KYC provider that owns it, and an investor identity to the investor's wallet.

### Authority Capabilities & Anti-Capabilities

| Authority | Intended quorum / Profile | Authorized Capabilities | Anti-Capabilities (What It Cannot Do) |
|---|---|---|---|
| **Governance** | High-quorum deliberative multisig | Set parameters (`notice`, `custodian`, `deposit_cap`, `wind_down_delay`, `min_epoch_duration`), propose/apply upgrades, propose/cancel wind-down, unpause the vault, pause/unpause the share token, transfer admin, finish each contract's one-time setup, co-sign compliance's `legal_transfer` as the share token's admin. Co-signing `recover_balance` always fails with the kit's identity stack: the verifier's `recovery_target` is `None`, and the registry refuses `recover_identity` (`RecoveryNotOffered`). After setup, these wait for the timelock: role grants, revoking the manager, admin hand-over, the custodian, lowering the notice or the wind-down delay, the minimum epoch duration in either direction, upgrades, the token's compliance and verifier swaps, the compliance contract's module and token-binding changes, the identity contracts' changes (required topics, trusted issuers, issuer and identity code, protocol addresses, the contracts each one reads, the registry's compliance authority), and oracle config changes other than a shorter freshness window. Revoking the treasury or the guardian stays instant, because taking a power away moves no value. | **Cannot pause the vault directly**; cannot move funds; cannot initiate custodian transfers; cannot attest prices; cannot bypass timelocks. |
| **Guardian** | Low-threshold fast-reaction multisig | `pause` (vault); `pause_nav` (oracle emergency price freeze). | **Cannot unpause**; cannot move funds; cannot block redemption requests; cannot block payable claims or cancellations. |
| **Treasury** | Operational capital multisig | `deploy_to_custodian` (moves free reserve). Capital comes back through `fund`, which anyone may call. | **Cannot deploy while anything is uncovered**; cannot touch escrowed subscription assets; cannot alter parameters or pause. |
| **Attester** | High-security attestation multisig | `attest` (submits a NAV report: the price, its expiry and a proof reference). | **Cannot price outside deviation band**; cannot violate cooldown; cannot operate on the vault directly. |
| **Compliance** | Legal / KYC operator multisig | As the identity registry's compliance authority (by deploy): delist and veto a wallet (`remove_identity`), lift a veto (`lift_veto`), list a wallet whose claims pass (`add_identity`), all at once; token interventions (`freeze`; `legal_transfer` co-signed by governance). | **Cannot list a wallet whose claims fail**, cannot list a wallet under an identity that wallet does not own, and cannot relist a vetoed one without lifting the veto; **cannot touch vault reserve**; cannot move a holder's shares without governance's signature in the same call; cannot move shares out of or into the vault's address, or freeze it once the token knows its vault (an earlier freeze makes the vault's `finish_setup` refuse); cannot pause vault operations; cannot bypass exit-only cash redemptions for an unfrozen holder — freezing holds a covered claim until it lifts, rather than paying or redirecting it. |
| **Manager (vault role)** | Operational keeper account; a role, not one of the five authorities | `close_epoch`: seals the open epoch at any time, nothing else. | **Cannot choose prices**; cannot mint, burn or move shares; cannot stop a sealed epoch from being priced; not sealing stalls requests only until the open epoch has run the minimum epoch duration, if one is set; cannot alter timelocks. After setup, granting or revoking it waits for the timelock. |
| **Manager (share-token role)** | The vault contract, alone: the vault's `finish_setup` refuses while another account holds it | `mint`, `burn`, `forced_transfer` on the share token: the vault mints and burns at claim and moves escrowed shares. | Cannot freeze, recover or make a legal transfer. After setup, granting or revoking it waits for the vault's timelock. See [`AUTHORIZATION_MATRIX.md`](./AUTHORIZATION_MATRIX.md) §2. |
| **Permissionless** | Any caller / keeper / investor | `close_epoch` once the open epoch has run the minimum epoch duration, `fulfill_epoch`, `request_deposit`, `cancel_deposit`, `claim_deposit`, `request_redeem`, `cancel_redeem`, `claim_redeem`, `fund`, `activate_wind_down`, `finalize_wind_down_round`, `claim_wind_down`. | Operations are strictly constrained by contract state, timing, and solvency guards. |

### Replacing a Compromised Attester

Pause first, so no report lands while the roles change, and lift the pause last:

1. Pause the NAV: the oracle's guardian calls `pause_nav`, or its admin calls `set_nav_paused(true)`. The oracle refuses every report and the vault prices nothing; sealed epochs reopen to cancellation. The vault also refuses deposits (`FeedNotValid`) until the new attester's first report in step 6.
2. Revoke the compromised attester: `revoke_role(attester, "attester", admin)` on the oracle. It is instant, during setup and after it.
3. Grant a replacement. During the oracle's setup, `grant_role` is instant. After it, propose a `GrantRole` change and apply it once the vault's delay has run, plus any time the vault spends paused. The NAV stays paused that whole time, at least seven days, so replacing an attester stops subscriptions for at least the timelock delay.
4. Clear the stored report: `clear_latest` (admin; only while the NAV is paused). Left in place, it is valid again once the pause lifts, and anyone can price with it any epoch sealed before it was accepted, until it expires. Skip this only if you know the report predates the compromise. The clear keeps the cleared price. After setup the next report waits from the clear: `cooldown_secs` if it stays within `max_up_bps` / `max_down_bps` of that price (`CooldownActive`), and otherwise the governance delay as it stands when the report is attested (`ClearDelayActive`). The cost: after a real jump larger than the caps, the oracle has no price for one delay.
5. Lift the NAV pause: `set_nav_paused(false)` (admin).
6. The new attester posts a report. Pricing resumes: an epoch can be priced once a report accepted after its seal is valid.

### Upgrading the Oracle from an Earlier Release

Releases before the proof reference stored the report as `nav_per_share`, `expires_at` and `timestamp`. This version stores `nav_per_share`, `expires_at`, `accepted_at`, `proof_hash` and `proof_uri`, and cannot read a report of the earlier shape. After an in-place upgrade, every call that reads the old report fails: `latest`, `nav_per_share`, `attested_at`, `is_stale` and `attest`, and also `state` and `ensure_consumable` while the NAV is not paused. The vault then cannot price or take a deposit, and cancelling a request in a sealed epoch fails. No migration rewrites the old report. Clear it instead:

1. Pause the NAV before the upgrade applies: the guardian calls `pause_nav`, or the admin calls `set_nav_paused(true)`. While the NAV is paused, `state` answers `Paused` without reading the report, so the vault prices nothing and requests in sealed epochs stay cancellable. Deposits are refused while the NAV is paused (`FeedNotValid`) or the feed cannot answer, so the vault takes none from here until the attester's report in step 5. If the upgrade applied first, pause the NAV at once: `pause_nav` does not read the report, and `clear_latest` reads only its price field.
2. Apply the upgrade: `apply_change` once its delay has run.
3. Remove the old report: `clear_latest` (admin). It reads only the price field of the stored entry and never decodes the whole report, so a report of the earlier shape is still cleared. It keeps that price.
4. Lift the NAV pause: `set_nav_paused(false)` (admin).
5. The attester posts a report with its proof. As after any clear, after setup it waits from the clear: `cooldown_secs` if it stays within the caps of the old report's price (`CooldownActive`), and otherwise the governance delay as it stands when the report is attested (`ClearDelayActive`). If the old entry holds no price the oracle can read, every report waits that delay.

The test `a_report_of_the_earlier_shape_is_cleared_and_replaced` stores a report of the earlier shape and recovers it this way. A fresh deployment has no such report and skips these steps.

### When the Manager or the Attester Stops

Pricing needs both roles. Once governance has set a minimum epoch duration, anyone can seal in the manager's place; nothing on chain replaces the attester. The kit assumes both keep working; until then, holders keep these ways out:

- **The manager stops sealing.** Requests in the open epoch stay pending, and each holder can still cancel: a deposit comes back as cash, a redemption as shares. Once governance has set a minimum epoch duration, anyone may seal the open epoch once it has been open that long; the earliest a holder then sees a price is the minimum plus the standing notice, counted from when the epoch opened. Without a minimum set, the way out is the same as today: governance grants a new manager, which after setup waits for the vault's timelock, at least seven days, plus any time the vault spends paused.
- **The attester stops reporting.** Once the last report expires, new deposits are refused (`FeedNotValid`). An epoch sealed after the last report has no readable price, so its requests stay cancellable, and claims already priced still pay. Governance revokes the attester on the oracle at once and grants a replacement, which waits for the timelock after setup, as in steps 2 and 3 above.
- **Neither comes back.** No holder can exit at a price. Governance can propose a wind-down; once its delay has run, anyone activates it, and its rounds pay every holder pro rata from the cash the vault holds and whatever the custodian returns through `fund`, with no price needed.

### Replacing a Claim Issuer or the Registry

Some identity changes turn verified holders into refused ones, and a refusal converts a priced deposit into a cash exit at the next epoch's price. After setup, each change below waits for the vault's timelock.

**Trusting a new issuer.** Deploy it straight from the uploaded issuer Wasm. Before proposing it, read its contract instance:

```sh
stellar ledger entry fetch contract-data --contract <issuer> --instance \
  --output json-formatted --network <network>
```

The output must show `"executable": { "wasm": "<hash>" }`, where `<hash>` is what `ClaimTopics::issuer_wasm()` returns. RPC `getLedgerEntries` on the contract's instance key returns the same entry. If the entry shows anything else, such as an executable reference, or does not decode, do not trust the issuer. The topics contract checks the code only once, when the issuer is added, and the owner of an issuer deployed through a reference can later swap in code that traps. A trapping issuer is a fault for every holder who relies on it: their priced deposits and share returns wait until governance replaces it.

**Replacing an issuer.**

1. Propose `AddTrustedIssuer(new, topics)` and `RemoveTrustedIssuer(old)` together.
2. Once the delay has run, apply the addition first. The new provider then allows its key (`allow_key`, naming the topics contract, which must trust the issuer for the topic), signs claims for the holders the old issuer served, and the holders add them (`add_claim`).
3. Apply the removal once those holders hold the new claims. From then on, a holder whose only claim on a topic came from the old issuer is refused (304), and its priced deposits convert.

Applied in the other order, a topic the old issuer served alone has no trusted issuer in between. The verifier then answers `Unavailable` for every holder: no one gets in, and priced deposits wait until the addition lands. An `UpdateIssuerTopics` change that takes a topic from its only issuer has the same effect, so apply the change that gives the topic another issuer first. During a wind-down only the removal can land, and a wind-down treats that fault like a refusal.

**Swapping the registry** (`VerifierChange::Registry`). Once the swap lands, every wallet the new registry does not link reads `IdentityNotFound` (321), a refusal, and its priced deposits convert. Before it lands, deploy the new registry with the same identity code and bind it to this verifier, and have each holder link the identity it already owns with `attach`. The vault's `identity_ready` also needs the new registry bound to the vault with its setup closed. Apply the swap once holders are linked, or accept the conversions.

---

### Comprehensive Entrypoint Permission Matrix

| Contract | Entrypoint | Calling Authority | Access Control Guard | Pausable? |
|---|---|---|---|---|
| **`AsyncVault`** | `request_deposit` | Investor (Caller) | `holder.require_auth()`; refused until setup finishes (`SetupOpen`), while the feed is not valid (`FeedNotValid`) and while the vault holds less than its pending escrow (`EscrowNotCovered`) | Yes (halted by pause) |
| **`AsyncVault`** | `cancel_deposit` | Investor (Caller) | `holder.require_auth()`; refused while the vault's balance cannot cover the refund (`EscrowNotCovered`) | No (open during pause) |
| **`AsyncVault`** | `claim_deposit` | Investor (Caller) | `holder.require_auth()` | No (open during pause) |
| **`AsyncVault`** | `request_redeem` | Investor (Caller) | `holder.require_auth()`; refused until setup finishes (`SetupOpen`) | No (open during pause; refused in a wind-down) |
| **`AsyncVault`** | `cancel_redeem` | Investor (Caller) | `holder.require_auth()` | No (open during pause) |
| **`AsyncVault`** | `claim_redeem` | Investor (Caller) | `holder.require_auth()` | No (always open) |
| **`AsyncVault`** | `close_epoch` | Manager; anyone once the open epoch has run the minimum epoch duration | `caller.require_auth()`; without `manager`, `MinEpochDurationNotElapsed` before the minimum, `AccessControlError::Unauthorized` when none is set; refused until setup finishes (`SetupOpen`) | No |
| **`AsyncVault`** | `fulfill_epoch` | Permissionless | None; refused until setup finishes (`SetupOpen`) | Yes (halted by pause) |
| **`AsyncVault`** | `pause` | Guardian | `#[only_role(caller, "guardian")]` | N/A |
| **`AsyncVault`** | `unpause` | Governance | `caller` must be the admin (`AdminRequired`), then `caller.require_auth()` | N/A |
| **`AsyncVault`** | `set_notice` | Governance | `#[only_admin]`; raising is instant, lowering is instant during setup, then `propose_change` | No |
| **`AsyncVault`** | `set_custodian` | Governance | `#[only_admin]`; instant during setup, then `propose_change`; never the vault itself (`InvalidCustodian`) | No |
| **`AsyncVault`** | `set_deposit_cap` | Governance | `#[only_admin]`; instant both ways | No |
| **`AsyncVault`** | `set_min_epoch_duration` | Governance | `#[only_admin]`; instant during setup, then `propose_change`; 1 to 30 days | No |
| **`AsyncVault`** | `set_wind_down_delay` | Governance | `#[only_admin]`; raising is instant, lowering is instant during setup, then `propose_change`; never below 7 days | No |
| **`AsyncVault`** | `finish_setup` | Governance | `#[only_admin]`; needs the wiring complete, the vault's own books empty, and no pending admin hand-over; once | No |
| **`AsyncVault`** | `setup_open` | Permissionless | None (view) | No |
| **`AsyncVault`** | `propose_wind_down` | Governance | `#[only_admin]`; new deposits stop until it is cancelled | No |
| **`AsyncVault`** | `cancel_wind_down_proposal` | Governance | `#[only_admin]` | No |
| **`AsyncVault`** | `activate_wind_down` | Permissionless | None (requires timelock elapsed) | No |
| **`AsyncVault`** | `finalize_wind_down_round` | Permissionless | None | No |
| **`AsyncVault`** | `claim_wind_down` | Shareholder (Caller) | `holder.require_auth()` | No |
| **`AsyncVault`** | `deploy_to_custodian` | Treasury | `#[only_role(caller, "treasury")]` | No (open during pause) |
| **`AsyncVault`** | `fund` | Anyone: the custodian, treasury or a backer | `caller.require_auth()`; the caller pays | No |
| **`AsyncVault`** | `propose_change` | Governance | `#[only_admin]`; after setup | No |
| **`AsyncVault`** | `cancel_change` | Governance | `#[only_admin]` | No |
| **`AsyncVault`** | `apply_change` | Governance | `#[only_admin]` | Refused if paused or winding down |
| **`AsyncVault`** | `pending_changes` | Permissionless | None (view) | No |
| **`AsyncVault`** | `grant_role`, `transfer_admin_role` | Governance | Instant during setup, then `propose_change` (a zero `live_until_ledger` cancels at once) | No |
| **`AsyncVault`** | `revoke_role` | Governance | `treasury`, `guardian`: instant. `manager`: instant during setup, then `propose_change` | No |
| **`AsyncVault`** | `set_role_admin` | None | Always refused (`UseTimelock`) | N/A |
| **`AsyncVault`** | `accept_admin_transfer` | Proposed Admin | The pending admin's `require_auth()`; refused during an active wind-down (`WindDownActive`) | No |
| **`NavOracle`** | `attest` | Attester | `#[only_role(caller, "attester")]` | Refused if the NAV is paused |
| **`NavOracle`** | `pause_nav` | Guardian | `#[only_role(caller, "guardian")]` | N/A |
| **`NavOracle`** | `set_nav_paused` | Governance | `#[only_admin]` | N/A |
| **`NavOracle`** | `set_config` | Governance | `#[only_admin]`; instant during setup, then only for a shorter `freshness_duration`; otherwise `propose_change` | No |
| **`NavOracle`** | `clear_latest` | Governance | `#[only_admin]` (requires NAV paused) | No |
| **`NavOracle`** | `bind_vault` | Governance (oracle admin) | `#[only_admin]`; during setup, once | No |
| **`NavOracle`** | `finish_setup` | Governance | `#[only_admin]`; needs a bound vault and no pending admin hand-over | No |
| **`NavOracle`** | `propose_change` | Governance | `#[only_admin]`; after setup | No |
| **`NavOracle`** | `cancel_change` | Governance | `#[only_admin]` | No |
| **`NavOracle`** | `apply_change` | Governance | `#[only_admin]`; after the vault's delay | Refused while the vault is paused or winding down |
| **`NavOracle`** | `pending_changes` | Permissionless | None (view) | No |
| **`NavOracle`** | `grant_role`, `transfer_admin_role` | Governance | Instant during setup, then `propose_change` (a zero `live_until_ledger` cancels at once) | No |
| **`NavOracle`** | `accept_admin_transfer` | Proposed Admin | The pending admin's `require_auth()`; refused during an active wind-down (`WindDownActive`) | No |
| **`NavOracle`** | `revoke_role` | Governance | Instant (`attester`, `guardian`) | No |
| **`NavOracle`** | `set_role_admin` | None | Always refused (`UseTimelock`) | N/A |
| **`ShareToken`** | `pause` | Admin (Governance) | `caller` must be the admin (`AdminRequired`), then `caller.require_auth()` | N/A |
| **`ShareToken`** | `unpause` | Admin (Governance) | `caller` must be the admin (`AdminRequired`), then `caller.require_auth()` | N/A |
| **`ShareToken`** | `mint`, `batch_mint` | Manager (Vault) | `#[only_role(operator, "manager")]` | Bypasses token pause |
| **`ShareToken`** | `burn`, `batch_burn` | Manager (Vault) | `#[only_role(operator, "manager")]` | Bypasses token pause |
| **`ShareToken`** | `forced_transfer`, `batch_forced_transfer` | Manager (Vault) | `#[only_role(operator, "manager")]` | Bypasses token pause |
| **`ShareToken`** | `legal_transfer` | Compliance, co-signed by Governance (token admin) | `#[only_role(caller, "compliance")]` and the admin's `require_auth()` in the same call, from two different accounts; never from or to the vault's address; the destination passes `verify_identity`; a reference of 1–128 bytes | Bypasses token pause |
| **`ShareToken`** | `set_address_frozen`, `freeze_partial_tokens`, `unfreeze_partial_tokens` and their `batch_` versions | Compliance | `#[only_role(operator, "compliance")]`; never freezes the vault's address once the token knows its vault | No |
| **`ShareToken`** | `recover_balance` | Compliance, co-signed by Governance (token admin) | `#[only_role(operator, "compliance")]` and the admin's `require_auth()` in the same call, from two different accounts; never from or to the vault's address; always fails with the kit's verifier, whose `recovery_target` is `None` | No |
| **`ShareToken`** | `set_compliance`, `set_identity_verifier` | Governance | `operator` must be the admin (`AdminRequired`), then `operator.require_auth()`; instant during setup, then `propose_change` | No |
| **`ShareToken`** | `bind_vault` | Governance (token admin) | `#[only_admin]`; during setup, once | No |
| **`ShareToken`** | `finish_setup` | Governance | `#[only_admin]`; needs a bound vault and no pending admin hand-over | No |
| **`ShareToken`** | `propose_change` | Governance | `#[only_admin]`; after setup; refused while the vault is winding down, except a grant of `compliance`; a compliance or verifier swap passes its check (`ComplianceNotBound`, `VerifierRefusesVault`) | No |
| **`ShareToken`** | `cancel_change` | Governance | `#[only_admin]` | No |
| **`ShareToken`** | `apply_change` | Governance | `#[only_admin]`; after the vault's delay; a compliance or verifier swap passes its check again | Refused while the vault is paused; while it winds down too, except a grant of `compliance` |
| **`ShareToken`** | `pending_changes` | Permissionless | None (view) | No |
| **`ShareToken`** | `grant_role`, `transfer_admin_role` | Governance | Instant during setup, then `propose_change` (a zero `live_until_ledger` cancels at once) | No |
| **`ShareToken`** | `accept_admin_transfer` | Proposed Admin | The pending admin's `require_auth()`; refused during an active wind-down (`WindDownActive`) | No |
| **`ShareToken`** | `revoke_role` | Governance | `compliance`: instant, the last holder included; a successor's grant waits one delay, during a wind-down too. `manager`: instant during setup, then `propose_change` | No |
| **`ShareToken`** | `renounce_role` | The role's holder | `caller.require_auth()`; the last `compliance` holder is refused (`LastComplianceHolder`) | No |
| **`ShareToken`** | `set_role_admin` | None | Always refused (`UseTimelock`) | N/A |
| **`IdentityVerifier`** | `bind_vault`, `finish_setup`, `add_protocol_address`, `remove_protocol_address`, `set_claim_topics_and_issuers`, `transfer_admin_role` | Governance (verifier admin) | `#[only_admin]`; the OpenZeppelin setter's `operator` must be the admin (`OperatorNotAdmin`); instant during setup, then `propose_change`; the bound vault cannot be removed (`VaultIsProtocol`) | No |
| **`IdentityVerifier`** | `propose_change`, `cancel_change`, `apply_change` | Governance | `#[only_admin]`; after setup; after the vault's delay; during a wind-down, `propose_change` and `apply_change` refuse every change except removing a protocol address (`WindDownActive`), which still waits the normal delay | `apply_change` refused while the vault is paused; while it winds down too, except removing a protocol address |
| **`IdentityVerifier`** | `verify_identity`, `check_claims`, `ready_for`, `is_protocol_address`, `recovery_target` | Permissionless | None (views; `recovery_target` is always `None`) | No |
| **`ClaimTopics`** | `bind_vault`, `finish_setup`, `add_claim_topic`, `remove_claim_topic`, `add_trusted_issuer`, `remove_trusted_issuer`, `update_issuer_claim_topics`, `transfer_admin_role` | Governance (topics admin) | `#[only_admin]`; OpenZeppelin's `operator` must be the admin (`OperatorNotAdmin`); instant during setup, then `propose_change`; a trusted issuer must run the kit issuer's code (`NotKitIssuer`) | No |
| **`ClaimTopics`** | `propose_change`, `cancel_change`, `apply_change` | Governance | `#[only_admin]`; after setup; after the vault's delay; during a wind-down, `propose_change` and `apply_change` refuse every change except removing a topic or a trusted issuer (`WindDownActive`), which still waits the normal delay. Removing a topic's last issuer leaves the verifier answering `Unavailable` (see "Replacing a Claim Issuer or the Registry") | `apply_change` refused while the vault is paused; while it winds down too, except removing a topic or a trusted issuer |
| **`IdentityRegistry`** | `bind_vault`, `bind_verifier`, `finish_setup`, `transfer_admin_role`, `propose_change`, `cancel_change`, `apply_change` | Governance (registry admin) | `#[only_admin]`; instant during setup, then through the timelock; a wind-down refuses every change | `apply_change` refused while the vault is paused |
| **`IdentityRegistry`** | `onboard`, `attach` | Investor (the wallet) | `account.require_auth()`; refused for a vetoed or already linked wallet; `attach` needs a kit identity the wallet owns; the verifier's `check_claims` must pass | No (open during a wind-down) |
| **`IdentityRegistry`** | `add_identity`, `batch_add_identity`, `remove_identity`, `lift_veto` | Compliance (the registry's compliance authority) | `operator` must be the compliance authority (`OperatorNotCompliance`), and it signs; instant, during a wind-down too; listing refuses a vetoed wallet, needs a kit identity the wallet owns (`NotIdentityOwner`) and needs `check_claims` to pass | No |
| **`IdentityRegistry`** | `recover_identity`, `bind_token`, `unbind_token` | None | Always refused (`RecoveryNotOffered`, `TokenBindingNotOffered`) | N/A |
| **`ClaimTopics`**, **`IdentityRegistry`**, **`IdentityVerifier`** | `accept_admin_transfer` | Proposed Admin | The pending admin's `require_auth()`; refused during an active wind-down (`WindDownActive`) | No |
| **`ClaimIssuer`** | `allow_key`, `remove_key`, `revoke_claim`, `invalidate_claims` | The KYC provider (issuer owner) | The owner's `require_auth()`; `allow_key` asks the topics contract the owner names (`registry`) whether it lists this issuer for the topic, then the issuer accepts the key on that topic whichever verifier asks (a verifier asks only the issuers its own topics contract lists); `remove_key` stops a key on a topic only once it is removed under every topics contract it was allowed under for that topic | No |
| **`InvestorIdentity`** | `add_claim`, `remove_claim` | The investor (identity owner) | The owner's `require_auth()`; `add_claim` stores a claim only if its issuer accepts it and its URI is at most 256 bytes (`ClaimUriTooLong`) | No |
| **`Compliance`** | `bind_token`, `unbind_token`, `add_module_to`, `remove_module_from` | Governance | `#[only_admin]`, `operator` is not read; instant during setup, then `propose_change` | No |
| **`Compliance`** | `bind_vault` | Governance (compliance admin) | `#[only_admin]`; during setup, once | No |
| **`Compliance`** | `finish_setup` | Governance | `#[only_admin]`; needs a bound vault and no pending admin hand-over | No |
| **`Compliance`** | `propose_change` | Governance | `#[only_admin]`; after setup; refused while the vault is winding down, except removing a module (the topics contract and the verifier let their own removals through; see their rows) | No |
| **`Compliance`** | `cancel_change` | Governance | `#[only_admin]` | No |
| **`Compliance`** | `apply_change` | Governance | `#[only_admin]`; after the vault's delay | Refused while the vault is paused; while it winds down too, except removing a module (the topics contract and the verifier let their own removals through; see their rows) |
| **`Compliance`** | `pending_changes` | Permissionless | None (view) | No |
| **`Compliance`** | `transfer_admin_role` | Governance | Instant during setup, then `propose_change` (a zero `live_until_ledger` cancels at once) | No |
| **`Compliance`** | `accept_admin_transfer` | Proposed Admin | The pending admin's `require_auth()`; refused during an active wind-down (`WindDownActive`) | No |
| **`Compliance`** | `created`, `transferred`, `destroyed` | The bound share token | The token's `require_auth()` (`TokenNotBound` otherwise); every module runs, but once a vault is bound a module's refusal or failure is ignored on a move into the vault, a mint to it and every burn (Invariant 10) | No |
| **`Sep40Feed`** | `propose_change` | Governance (the vault's current) | The vault's `governance()`, read fresh on this call, signs (`NoGovernance` otherwise); refused while the vault winds down (`WindDownActive`) or an upgrade already waits (`UpgradeAlreadyPending`) | No |
| **`Sep40Feed`** | `cancel_change` | Governance (the vault's current) | The vault's `governance()`, read fresh on this call, signs (`NoGovernance` otherwise); the change must be pending (`ChangeNotFound`) | No |
| **`Sep40Feed`** | `apply_change` | Governance (the vault's current) | The vault's `governance()`, read fresh on this call, signs (`NoGovernance` otherwise); timelocked on the vault's clock (`ChangeNotReady`, `DelayBelowNotice`) | Refused if the vault is paused or winding down |
| **`Sep40Feed`** | `base`, `assets`, `decimals`, `resolution`, `price`, `prices`, `lastprice`, `vault`, `setup_open`, `pending_changes` | Permissionless | None (views) | No |

---

## 4. Deployment Runbook Summary

A clean deployment executes in three sequenced phases, plus an optional
fourth to add the SEP-40 feed:

1. **Phase 1: Contract Deployment**
   - Upload the claim issuer and investor identity Wasms, then deploy `compliance`, `claim_topics` (with the issuer's Wasm hash), `identity_registry` (with the identity's Wasm hash), `identity_verifier` (with the registry and the topics contract), one `claim_issuer` per KYC provider (owned by the provider), `share_token`, `nav_oracle`, and `async_vault` with constructor arguments matching `environments.toml`. Deploy each issuer straight from the uploaded Wasm, not through an executable reference: the topics contract checks an issuer's code only when it is added.
   - The harness deploy script (`scripts/harness/deploy.ts`) gives each authority one key on the local network and testnet. On mainnet it holds only two setup keys, a deployer and a setup governance key; every other role is an address the owner supplies in `scripts/harness/mainnet.json`, and the deploy refuses one that is a setup key. A mainnet deploy reads the deposit asset issuer's auth flags and reports them, refusing on no flag, and leaves every setup open: the hand-over (`npm run handover`) moves governance to the owner, checks that no setup key keeps a role, and the owner closes each setup. The deploy creates no multisig account: `npm run multisig` sets each authority up as one from signer keys the implementer names, the mainnet deploy refuses unless guardian, treasury, attester, compliance and compliance-backup pass its policy, and governance becomes one after the hand-over. See the design doc's [§8.10](./strata-product-and-architecture.md#810-deployment).
2. **Phase 2: Post-Deployment Role Wiring**
   - Call `ShareToken::grant_role(vault_address, "manager", governance)` to authorize lazy share minting and burning.
   - Call `ShareToken::grant_role(backup, "compliance", governance)` for a second compliance account kept cold, before the token's `finish_setup`. Required: lifting a freeze needs a `compliance` holder, and after setup a new one waits one timelock delay.
   - Call `ShareToken::bind_vault(vault_address)`, then `ShareToken::finish_setup()`. The token's admin changes are instant until then and wait for the vault's timelock afterwards.
   - Wire the identity stack, each call signed by governance unless noted: `ClaimTopics::add_claim_topic(topic, governance)` for each topic the fund requires, `ClaimTopics::add_trusted_issuer(issuer, topics, governance)`, then `ClaimIssuer::allow_key(public_key, claim_topics_address, topic)` signed by the provider, then `IdentityRegistry::bind_verifier(verifier_address)`. Call `bind_vault(vault_address)` and then `finish_setup()` on the topics contract, the registry and the verifier. Binding makes the vault a protocol address of the verifier, so the vault's own escrow moves never depend on a claim. Their changes are instant until then and wait for the vault's timelock afterwards.
   - Call `Compliance::bind_token(share_token_address, governance)` to link SEP-57 rule verification, then `Compliance::bind_vault(vault_address)` and `Compliance::finish_setup()`. Its module and binding changes are instant until then and wait for the vault's timelock afterwards. A compliance contract binds at most 75 tokens, OpenZeppelin's limit; one more fails with `TokenBinderError::MaxTokensReached`.
   - Call `NavOracle::bind_vault(vault_address)`, then `NavOracle::finish_setup()`. The oracle's admin changes are instant until then and wait for the vault's timelock afterwards.
   - Call `set_min_epoch_duration(secs)` on the vault while setup is open, so the protection is on from the start: anyone can then seal an epoch once it has run that long. Set it above the manager's usual epoch length, so an outsider only seals once the manager has really stopped, not while a normal epoch is still running. Left unset, only the manager seals, and once setup closes the minimum changes only through the timelock.
   - On the vault, call `set_custodian(custodian)`, `set_notice(secs)` and, if initial capital intake is bounded, `set_deposit_cap(cap)`. All three are instant during setup, so deposits never open without the cap. The custodian is required, and the vault's own address is refused (`InvalidCustodian`).
   - Then call `finish_setup()` on the vault. It refuses with `SetupIncomplete` until every wiring step above is in place, the token has no shares outstanding and the vault's address is not frozen on it. It also needs the identity stack ready for this vault (`identity_ready`) and governance as the compliance contract's admin (`compliance_governed`). It also needs the asset to have the token's decimals, four different addresses for the asset, the token, the oracle and the vault, an oracle that answers `state()` and `freshness_duration()`, and the vault's own books empty: the first epoch, with no deposit or redemption booked in it, nothing committed, and no shares owed or to burn. It refuses with `AdminTransferPending` while an admin hand-over offered during setup is pending. `health()` shows which check is false. The vault takes no deposit, redemption, seal or pricing before it.
3. **Phase 3: Operational Parameterization**
   - Oracle reporter submits the genesis NAV attestation (`attest`). Deposits open only once it is valid, so post it before announcing the vault.
   - Investors onboard themselves: the provider signs each required topic's claim for the address `IdentityRegistry::identity_address(wallet)` returns, and the investor calls `IdentityRegistry::onboard(wallet, claims)`, signing and paying for it. A claim's data is OpenZeppelin's expiry header followed by the provider's payload, which the kit never reads. Its URI is not signed and holds at most 256 bytes (`MAX_CLAIM_URI_LEN`); a longer one fails the onboarding with `ClaimUriTooLong`. Keeping each identity contract alive is an operator task: `npm run extend` keeps the uploaded identity Wasm alive, not the identities deployed from it.
4. **Phase 4 (optional): The SEP-40 feed**
   - Deploy `sep40_feed` with the vault's address. There is nothing to wire: the feed reads the vault on every call, and the vault does not know the feed exists.

---

## 5. Storage Lifetime (TTL) Policy

Soroban archives a persistent entry, a contract instance or a Wasm when its
time to live (TTL) runs out. Archiving loses nothing: the entry keeps its
value, and a transaction that includes the restore brings it back and pays for
the restore. Simulation adds the restore to a transaction that touches the
entry (see **Restoring**).
Only a temporary entry is gone when its TTL runs out, and from then on it
reads as absent. The kit's own code stores nothing in temporary storage. Two
OpenZeppelin entries it uses are temporary on purpose: a share-token allowance
(`approve`) and an offer of a contract's admin role (`transfer_admin_role`).
Each lasts until the `live_until_ledger` its caller set, and after that reads
as no allowance or no offer. An archived entry therefore costs a restore fee
and needs a client that sends the restore; it never loses state.

The kit runs the same code on every network. Each persistent entry, the
contract instance included, has a target lifetime and a threshold one day
shorter. Writing an entry does not extend it on its own: an entry goes back to
its target only when a call asks for that and its TTL has fallen to the
threshold. The kit's storage helpers ask on every read and every write of the
kit's own entries. OpenZeppelin asks when it reads an entry that already
exists, never when it writes one, so the kit reads back each entry it creates
through OpenZeppelin. The transaction that creates an entry therefore extends
it to its target at once. The network decides only how long a new entry lives
before any extension (see **Network settings**).

| Contract | What it extends | When | To how long |
|---|---|---|---|
| `async_vault` | Its instance, and every persistent entry it reads or writes: epochs, requests, settlements, wind-down positions, pending governance changes | Every call that reads or writes the entry | 30 days (518,400 ledgers), once 29 days or less remain |
| `nav_oracle` | Its instance, the latest report, and each pending governance change it reads or writes | `attest` extends the instance and the report; `bind_vault`, `finish_setup`, `grant_role`, `transfer_admin_role`, `propose_change`, `cancel_change` and `apply_change` extend the instance; every other call extends whichever entry it reads or writes | Same |
| `share_token` | Its instance, each balance and freeze entry it writes, the supply entry, and each pending governance change it reads or writes | Every call that moves shares or changes token settings: `transfer`, `transfer_from`, `approve`, `mint`, `burn`, `forced_transfer`, `legal_transfer`, the seven batch calls, freezes, recovery, `set_compliance`, `set_identity_verifier`, `pause`, `unpause`, `grant_role`, `revoke_role`, `transfer_admin_role`, `bind_vault`, `finish_setup`, `propose_change`, `cancel_change`, `apply_change`; also the reads `balance` and `total_supply`, which may be the only token calls during a wind-down | Same |
| `identity_verifier` | Its instance, each protocol address entry, and each pending governance change it reads or writes | `verify_identity`, `check_claims` and every admin call extend the instance; adding a protocol address, directly or through the timelock, and reading one extend that entry | Same |
| `claim_topics` | Its instance, the entries an added topic or issuer creates, and each pending governance change it reads or writes | Every admin call extends the instance, and so does `get_claim_topics_and_issuers`, which every verification calls; adding a topic or a trusted issuer, directly or through the timelock, reads back the lists it writes through OpenZeppelin, which extends them | The instance and pending changes: same. The lists: OpenZeppelin's lengths |
| `identity_registry` | Its instance, each wallet's link and veto entry, and each pending governance change it reads or writes | Every call that writes, and `stored_identity`, extend the instance; every read or write of a link or a veto extends that entry | Same |
| `claim_issuer` | Its instance and each invalidation cutoff | `is_claim_valid` extends the instance and reads the cutoff through the kit's storage; `invalidate_claims` writes the cutoff. OpenZeppelin's own entries (keys, revocations, nonces) keep its lengths | Same |
| `investor_identity` | Its instance, through the owner entry it stores there; its claims are OpenZeppelin's | `owner`, `add_claim` and `remove_claim` read the owner and extend the instance, and so does `get_claim`, which every verification calls. A new claim starts at the network's minimum lifetime, and OpenZeppelin extends it when it reads it. An identity nobody verifies or changes archives like any other entry: `npm run extend` keeps the uploaded identity Wasm alive, not the identities | The instance: same. Claims: OpenZeppelin's lengths |
| `compliance` | Its instance, the modules and bound tokens it writes, and each pending governance change it reads or writes | Every hook the token calls (`created`, `transferred`, `destroyed`) and its admin calls | Same |
| `async_vault`, `share_token`, `nav_oracle` | The four entries a grant writes: the account's role, its member-list slot, the member count and the role list | Each grant (in the constructor, `grant_role` and an applied `GrantRole` change) extends all four. After that, a role check extends only that account's role entry; the slot, the count and the list are extended only by grants and by calls that list role members (such as the vault's `manager()` or the token's `get_role_member_count`) | 90 days (1,555,200 ledgers), once 89 days or less remain |
| `sep40_feed` | Its instance, and each pending change it reads or writes | Every call that reads it, a quote or a view included, and every governance call (`propose_change`, `cancel_change`, `apply_change`); pending changes are extended as the other contracts' queues | Same |

The kit's own lengths are the constants in `crates/strata-storage`
(`PERSISTENT_EXTEND_AMOUNT`, `INSTANCE_EXTEND_AMOUNT`, and thresholds one day
shorter). The entries OpenZeppelin stores keep OpenZeppelin's own lengths. All
of them are fixed in code: a governance setting would add an admin power for
little gain.

**Pending governance changes.** A change waiting in the timelock of
`async_vault`, `share_token`, `nav_oracle`, `compliance`, `claim_topics`,
`identity_registry` or `identity_verifier` lives as a persistent entry,
extended to 30 days when it is proposed. The wait itself can run up to 90 days
(`strata_timelock::MAX_DELAY`), so a change nobody touches can archive before it is
due. Nothing is lost: the call that applies it restores the archived entry
itself and pays the restore fee, the same as any other archived entry.
`npm run extend` also keeps it alive. It reads each contract's open ids from
the contract's instance, where the timelock stores them, so it never reads the
pending entries to find them. It builds each entry's storage key the way the
timelock crate does, and a test checks that the two agree. If the entry has
archived, it restores it, then extends it the same 30 days as every instance
and Wasm.

**What OpenZeppelin extends, and what the kit adds.** `stellar-tokens` 0.8.0
stores the share token's balances, supply and freeze entries, the
compliance contract's modules and bound tokens, the topics contract's topic and
issuer lists, each identity's claims, and each issuer's keys, revocations and
nonces. `stellar-access` 0.8.0 stores
the roles of the vault, the token and the oracle. OpenZeppelin extends an
existing entry when it reads it: balances, supply, freezes, modules and bound
tokens to 30 days, roles to 90. It does not extend an entry when it writes
one, so a new entry would start at the network's minimum lifetime and wait for
a later caller to read it. The kit closes that gap by reading back what it
writes, through OpenZeppelin's own reads, in the same call:

- the share token reads back each balance and freeze entry after `mint`,
  `burn`, `transfer`, `transfer_from`, `forced_transfer`, `legal_transfer`,
  `recover_balance`, `set_address_frozen`, `freeze_partial_tokens`,
  `unfreeze_partial_tokens` and the seven batch calls, and the supply entry
  after `mint` and `batch_mint`;
- the vault, the token and the oracle read back every entry a grant writes (the
  account's role, its place in the member list, the member count and the list
  of roles) after each grant in their constructors, in `grant_role`, and in an
  applied `GrantRole` change;
- the compliance contract reads back the hook's modules after `add_module_to`
  and an applied `AddModule` change, and the bound tokens after `bind_token` and
  an applied `BindToken` change;
- the topics contract reads back the topic list and the topic's issuers after
  adding a topic, and the issuer list and the issuer's topics after adding a
  trusted issuer, directly or through the timelock.

So a new balance, freeze, role, module, bound-token, topic or trusted-issuer entry reaches its target
in the transaction that creates it, and the kit keeps OpenZeppelin's thresholds
without copying them. A revoke creates nothing: it rewrites the member count and
moves the last member into the freed slot with plain writes, and extends none
of the entries it moves. Allowances are temporary entries that live until their
`live_until_ledger`. OpenZeppelin never extends an instance; the kit does, as
above. The token's total supply and metadata live in its instance.

**Network settings.** Each network sets how long a new persistent entry lives
and how far one extension can reach. Validators can change these settings by
vote; the kit hardcodes neither. Check
[Stellar Lab's network limits](https://lab.stellar.org/network-limits) for
current values.

| Setting | Testnet | Mainnet |
|---|---|---|
| Minimum lifetime of a new persistent entry | 120,960 ledgers (about 7 days) | 2,073,600 ledgers (about 120 days) |
| Longest lifetime one extension can reach | 3,110,400 ledgers (about 180 days) | 3,110,400 ledgers (about 180 days) |

Read over RPC on 2026-10-20.

**What this means on each network.** On testnet a new entry would live about 7
days, less than any threshold, so renewals start in its first week: the
transaction that creates it extends it to its target, and from the next day any
call that reads it renews it. On mainnet a new entry already lives 120
days, more than any target, so the extension in the creating transaction
changes nothing. No call renews a 30-day entry there until about the fourth
month (day 91), or a role until day 31. A restored entry comes back with the
network's minimum lifetime, so a mainnet restore pays at least 120 days of
rent.

**Why the same values on every network.** The protocol already applies each
network's minimum, so mainnet entries start at 120 days without the kit knowing
it. The same Wasm runs on testnet and on mainnet, so what is tested on testnet
is what ships; a build-time network profile would mean two Wasm files to
review. The threshold one day under the target means an entry in daily use is
renewed at most once a day, for about a day of rent. Capping each extension
(`extend_ttl_with_limits`) would let rarely used entries archive sooner, and
each of those restores would pay at least 120 days of rent on mainnet.

**Who pays.** The account that sends a transaction pays the rent for every
extension that transaction triggers. The transaction that creates an entry pays
for its target, or for the network's minimum when that is longer: 30 or 90 days
on testnet, 120 days on mainnet. A later call pays only to bring an entry back
to its target once it has fallen to its threshold: about a day of rent when
the entry is read daily, up to a whole target after a long quiet period. A
restore pays for the network's minimum, as above.

**What frontends should do.**

- Expect uneven renewal fees. The first call after a quiet period pays to renew
  every entry it reads that has fallen to its threshold, so the same call can
  cost more after a quiet week than on a busy day.
- Simulate again just before submitting. The fee comes from the simulation. If
  an entry falls to its threshold between simulation and submission, the call
  pays a renewal the fee does not cover, and the transaction fails.
- Let RPC add a restore when simulation asks for one. When a call needs an
  archived entry, simulation adds its restore to the transaction (see
  **Restoring**). Submit the transaction as simulated, restore included.

**Idle deployments.** An entry nobody reads archives when its lifetime runs
out: 30 days after its last renewal (90 for a role), and on mainnet never
sooner than 120 days after it was created. Run
`STELLAR_ACCOUNT=<funded account> npm run extend -w scripts/harness` after
every deploy and before a long quiet period. It restores, when archived, and
extends four kinds of entry only, by default by 30 days on the local network
and testnet and by 120 days on mainnet (`--days <n>` sets another length):
each contract instance, the Wasm it runs, the investor identity Wasm, and each
pending timelock change. Other entries, such as balances and
roles, are restored by the call that needs them (see **Restoring**). It reads
the contracts in `environments.toml [staging.contracts]`; `--env <name>` picks
another environment, and `--config <record>` reads a deployment record instead.
With `--config` it uses the network the record names, unless `--env` names
another, and it prints the network and RPC before it sends anything. Put flags
after `--`, or npm swallows them:
`npm run extend -w scripts/harness -- --config <record>`.
Extending needs no authority, so any funded account can pay.

**Restoring.** Since Protocol 23 an invocation can restore archived entries
itself, so a call to an archived contract usually goes through once simulation
adds the restore. Restoring many entries in one transaction can still hit
per-transaction limits. Restore them first, in batches: each
`RestoreFootprintOp` transaction takes as many entries as the limits allow.
`stellar contract restore` sends one: `--id <contract>` restores an instance,
`--id <contract> --key-xdr <key>` a data entry, and `--wasm-hash <hash>` a
Wasm. After a restore, simulate the call again before sending it.

**Replacement contracts.** A compliance contract, identity verifier or identity
registry from outside the kit must extend its own instance and entries the same
way, each entry in the transaction that creates it, or the share token stops
working when they archive.

---

## 6. Contract Interfaces for Adopters

The vault reaches the other contracts only through these traits. An adopter
who replaces one implements the trait, and the compiler checks the
implementation against what the vault calls.

| Interface | Defined in | Implemented here by | What the vault calls |
|---|---|---|---|
| `OracleFeed` | `crates/strata-bindings` | `nav-oracle` | `state`, `nav_per_share`, `attested_at`, `freshness_duration` |
| `FungibleToken` | OpenZeppelin `stellar-tokens` 0.8.0 | `share-token` | `transfer`, `balance`, `decimals` |
| `FungibleTotalSupply` | OpenZeppelin `stellar-tokens` 0.8.0 | `share-token` | `total_supply` |
| `RWAToken` | OpenZeppelin `stellar-tokens` 0.8.0 | `share-token` | `mint`, `burn`, `forced_transfer` |
| `IdentityVerifier` | OpenZeppelin `stellar-tokens` 0.8.0 | `identity-verifier` | `verify_identity`: the vault on its own address at setup and on a holder when it reads the holder's standing; the share token on every mint and transfer |
| `VerifierSetup` | `crates/strata-bindings` | `identity-verifier` | `ready_for(vault, governance)`, at setup and in `health()` |

The kit's identity contracts use one more trait among themselves:
`ClaimsCheck` (`crates/strata-bindings`), whose `check_claims` the registry
calls on the verifier before it links a wallet.

A feed that implements `OracleFeed` can replace `nav-oracle`; it must report
`Stale` once its report outlives `freshness_duration`, and `attested_at` must
be the ledger time the report was accepted, not a time the reporter supplies.

A verifier that replaces `identity-verifier` must answer `ready_for`, or the
vault's setup cannot finish. When it cannot answer, it must fail with a code of
its own and never with 304 or 321: the vault reads those two as a refusal, which
converts a priced deposit and burns a zero-asset claim.

Two more traits connect the share token, the oracle, the kit's compliance
contract and the three governed identity contracts to the vault's timelock. The
vault implements `ClockSource` (`crates/strata-timelock`), and each of them
reads its `timelock_clock` to time its own changes. Each implements
`VaultBinding` (`crates/strata-bindings`): `vault` names the vault it is bound
to, and `setup_open` says whether its admin changes are still instant.

The vault's `finish_setup` reads the token and the oracle through
`VaultBinding` and refuses until each reports this vault with its own setup
closed. It reads the compliance contract the same way, but accepts one that
does not answer `VaultBinding`: such an external module changes its modules off
the vault's clock, which is a trust assumption, though it must still name
governance as its admin. It also reads the token's
`manager` members (OpenZeppelin `AccessControl`), its `total_supply` and
`decimals` (`FungibleToken`) and the asset's `decimals`, runs
`verify_identity` on its own address, asks the token's verifier
`ready_for(vault, governance)` (`VerifierSetup`), reads `linked_tokens` from the
token's compliance contract (OpenZeppelin `TokenBinder`) and its `get_admin`
(OpenZeppelin `AccessControl`), and calls the oracle's
`state` and `freshness_duration` (`OracleFeed`). A replacement for any of these
must answer those calls, or the vault's setup cannot finish.

After setup, the share token makes the same check before it swaps a contract,
when the swap is proposed and again when it applies. New compliance rules must
list the token in `linked_tokens`, and rules that answer `VaultBinding` must
name the token's vault with their setup closed. Like `finish_setup`, the token
accepts an external module that does not answer `VaultBinding`, on trust. A new
identity verifier must accept the vault's address in `verify_identity`.

The SEP-40 feed reaches the vault through one more trait, in the other
direction: `VaultView` (`crates/strata-bindings`), implemented by `async-vault`
(`asset`, `share_token`, `oracle`, `wind_down`, `governance`). The feed itself
implements `PriceFeed` (`crates/sep40`), the SEP-40 interface. A replacement
vault must answer `VaultView` for the feed to quote it; the feed's constructor
checks this once, at deployment.

---

## 7. Error Codes and Entrypoint Docs

Each kit contract owns a block of error codes. A call that fails inside
another contract returns that contract's code: a share transfer to an address
the identity verifier refuses returns `304`, not a share-token code. The blocks
never overlap, so
a code inside them always names the kit contract that raised it. OpenZeppelin's
codes are shared: every contract built on its libraries returns the same code
for the same failure, so `304` says what failed, not where.

| Contract | Error enum | Block | Codes in use |
|---|---|---|---|
| `nav_oracle` | `OracleError` | 3000–3999 | 3001–3021, 3023–3028 |
| `async_vault` | `VaultError` | 6000–6999 | 6000–6001, 6005, 6007, 6009, 6012, 6014, 6029–6035, 6037–6078 |
| `share_token` | `ShareTokenError` | 7000–7999 | 7000–7013, 7015–7019 |
| `compliance` | `ComplianceContractError` | 8000–8999 | 8001–8011 |
| `sep40_feed` | `FeedError` | 9000–9999 | 9001–9008 |
| `identity_verifier` | `VerifierError` | 10000–10199 | 10000–10013 |
| `identity_registry` | `IdentityRegistryError` | 10200–10399 | 10200–10220 |
| `claim_topics` | `ClaimTopicsContractError` | 10400–10599 | 10400–10413 |
| `claim_issuer` | `ClaimIssuerContractError` | 10600–10799 | 10600–10605 |
| `investor_identity` | `InvestorIdentityError` | 10800–10999 | 10800 |

The blocks are defined once, in `crates/strata-bindings` (`ORACLE_ERRORS`,
`VAULT_ERRORS`, `TOKEN_ERRORS`, `COMPLIANCE_ERRORS`, `FEED_ERRORS`,
`IDENTITY_ERRORS`; the five identity contracts split `IDENTITY_ERRORS` into
the blocks above). Each contract declares its enum through
`strata_bindings::error_enum!`, and the build fails if a code leaves its
contract's block or two blocks overlap. A code is never reused: a removed
variant leaves its number retired. The identity verifier refuses with
OpenZeppelin's codes, `RWAError::IdentityVerificationFailed` (304) and
`IRSError::IdentityNotFound` (321), and fails with its own `Unavailable`
(10002), never 304 or 321, when a contract it depends on fails or no issuer
can answer: no topic is required, or a required topic has no trusted issuer.
Which issuer errors count as a refusal is listed once, in
`strata_bindings::ISSUER_REFUSALS`: OpenZeppelin's 350 and 357, and the claim
issuer's 10600 to 10605.
OpenZeppelin's libraries keep their codes outside the kit's blocks: below 3000
in the modules the kit uses, and from 4000 to 5999 in its governance crate.

Every entrypoint the kit defines or overrides carries a doc in its contract's
spec, so generated clients and block explorers show it. The doc is a one-line
summary, then `# Arguments`, `# Errors`, `# Events` and `# Authorization`; a
section that would be empty is left out, so a view has no `# Events` and no
`# Authorization`. Functions that OpenZeppelin's traits add without an
override keep OpenZeppelin's docs.

- Amounts are in the asset's base units and shares in the share token's base
  units. Prices are asset base units per share base unit, times 10^14 (14
  decimals).
  Times and durations are in seconds; `live_until_ledger` is a ledger number.
- An error named without its enum is the contract's own. Any other error
  carries its enum, as in `AccessControlError::Unauthorized`.
- `NotInitialized` and `AccountingMismatch` are not listed per entrypoint. They
  mean the contract's own state is broken, and any call that reads the broken
  entry can return them.
- A call into another contract can fail with that contract's error. The docs
  name the ones a caller should plan for, such as the asset's own error when
  the payer cannot pay. A replacement identity verifier or compliance module
  may refuse with codes of its own.
