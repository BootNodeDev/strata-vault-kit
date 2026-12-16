# Configuration Guide

This guide lists what you decide when you launch a vault from this kit, in the
order you decide it: before the deploy, during setup, and after setup. For each
decision it says what the value controls and what each choice changes for
investors and for you, the operator. It also gives the limits the contracts
enforce, and what they leave to you.

Where a contract refuses a bad value, the guide names the error, its code and
one Rust test that shows the refusal, as `path::test_name`. The kit
specification ([`kit-spec.md`](./kit-spec.md)) lists every parameter and
entrypoint contract by contract. The design document
([`strata-product-and-architecture.md`](./strata-product-and-architecture.md))
explains why the protocol works this way.

The repository deploys to a local network, to testnet and to mainnet. The
[Deployment Runbook](./DEPLOYMENT_RUNBOOK.md) takes a deployment through
testnet and mainnet.

## Terms used here

- **Setup.** Each contract starts with its setup open. While it is open, the
  contract's admin changes take effect at once, and the vault takes no
  deposit, redemption, seal or pricing (`SetupOpen`, 6064). Each contract's
  `finish_setup` closes it for good.
- **At once.** The change takes effect in the call that makes it.
- **Waits for the timelock.** Governance proposes the change with
  `propose_change` and applies it with `apply_change` once the vault's delay
  has run: 7 days unless governance changes it, plus every second the vault
  spends paused. The share token, the oracle, the compliance contract, the
  three identity contracts and the SEP-40 feed all wait on the vault's clock.
- **Durations** are seconds of ledger time.
- **Amounts** are base units of the asset. A classic Stellar asset has 7
  decimals, so 1 USDC is `10000000`.
- **Prices** have 14 decimals: the asset base units one share base unit is
  worth, times 10^14. The asset and the shares both have 7 decimals, so a share
  worth 1 USDC is `100000000000000`.

## 1. Before the deploy

These values go into the contracts' constructors. Some can still change during
setup, some later through the timelock, and some never.
[Section 1.7](#17-what-each-constructor-fixes) lists which.

### 1.1 The deposit asset

- **Controls:** what investors deposit and are paid in. The vault takes the
  asset's token contract (`asset`) in its constructor.
- **Options:** any token contract with the share token's 7 decimals. Every
  classic Stellar asset has 7 through its Stellar Asset Contract. A Soroban
  token with other decimals needs a fork of the share token.
- **Limits:** the vault's `finish_setup` refuses with `SetupIncomplete` (6067)
  while the asset's decimals differ from the share token's. It refuses the
  same way unless the asset, the share token, the oracle and the vault are
  four different addresses. Test:
  `contracts/async-vault/src/test/setup.rs::every_wiring_step_is_checked_before_setup_finishes`.
- **Left to you:** the asset's issuer can freeze or claw back the vault's
  balance, and nothing in the kit can stop it. The deploy script does not read
  the asset's authorization flags yet. Choose an issuer whose powers you can
  explain to investors.
  [THREAT_MODEL X10](./THREAT_MODEL.md#x10-the-deposit-assets-issuer-freezes-or-claws-back-the-vaults-cash)
  describes what the vault pays first after a clawback.

### 1.2 The share token

- **Controls:** the token investors hold. Its constructor takes a `name` and a
  `symbol`, its `admin`, and the account that gets the token's `compliance`
  role (`compliance_authority`). It also takes the two contracts it consults
  on every mint and transfer: the compliance contract (`compliance`) and the
  identity verifier (`identity_verifier`). It fixes the decimals at 7.
- **Options:** the name and the symbol are the token's metadata, which wallets
  and explorers show. The admin should be governance, and
  `compliance_authority` the compliance authority's account (section 1.3).
- **Limits:** none on the name or the symbol.
- **Left to you:** the vault's `finish_setup` does not check that the token's
  admin is governance. Section 1.3 says what you lose if it is not.

### 1.3 The five authorities

The kit spreads control across five authorities: governance, guardian,
treasury, attester and compliance. The design document calls the attester
"attestation" ([§5](./strata-product-and-architecture.md#5-actors),
[§8.3](./strata-product-and-architecture.md#83-components-and-authorities)).
Each is meant to be a Stellar account with several signers and a threshold.

| Authority | What it can do | Profile in the kit spec | Typical holder | Constructor parameters it fills |
|---|---|---|---|---|
| Governance | Sets parameters, grants roles, proposes and applies changes and upgrades, proposes a wind-down, unpauses the vault, pauses the share token, closes each contract's setup | High-quorum deliberative multisig | The fund's board or directors | Vault `roles.governance` (it becomes the vault's admin); `admin` of the share token, the oracle, the compliance contract, the claim topics, the identity registry and the identity verifier |
| Guardian | Pauses the vault and pauses the NAV. Cannot unpause | Low-threshold fast-reaction multisig | An on-call operations or security team | Vault `roles.guardian`; oracle `guardian` |
| Treasury | Sends free reserve to the custodian (`deploy_to_custodian`) | Operational capital multisig | Fund operations or finance | Vault `roles.treasury` |
| Attester | Reports the NAV (`attest`) within the oracle's limits | High-security attestation multisig | The fund administrator or valuation agent | Oracle `attester`. The vault's `roles.attester` is not read |
| Compliance | Freezes holders; lists, delists and vetoes wallets; with governance's co-signature, moves a holder's shares on a legal order | Legal or KYC operator multisig | The compliance officer or transfer agent | Share token `compliance_authority`; identity registry `compliance`; vault `roles.compliance`, read only by the check below |

The full list of what each can and cannot do is in the kit spec's
[§3](./kit-spec.md#3-role--authority-matrix).

Other accounts you choose, none of them an authority:

- **Manager.** A vault role that seals the open epoch (`close_epoch`) and
  nothing else. It cannot choose a price. It can be an operations key or a bot.
  Set it with the vault's `roles.manager`.
- **Custodian.** The account that receives capital the treasury deploys. Set
  during setup (section 2.1).
- **KYC provider.** Owns its claim issuer contract for good and signs
  investors' claims (section 1.5).
- **Second compliance holder.** A cold spare of the share token's `compliance`
  role (section 2.6). It can act as compliance alone, so `npm run multisig`
  holds it to the compliance policy as the sixth account it checks
  (`compliance-backup` in `multisig.json`).
- **Deployer.** Pays for the uploads and the contract creations and holds no
  role afterwards.

**Multisig.** The contracts see addresses only. The quorum lives on the
Stellar account: its signers, their weights and its thresholds. `npm run
multisig` sets each authority up from `multisig.json` and checks it
([runbook section 8](./DEPLOYMENT_RUNBOOK.md#8-making-each-authority-a-multisig)).
Every authority has master weight 0, and the signers left after losing any
one key must still reach its high threshold. Low equals medium, and high is
at least medium: a change of signers or thresholds needs only the high
threshold, so a lower one would let fewer keys than the quorum rewrite the
account. The rest depends on the authority:

| Authority | Low and medium | High |
| --- | --- | --- |
| Governance (`owner`) | a majority of the signer weight | equal to medium |
| Guardian | 1: any one signer can pause | above half the signer weight |
| Treasury, attester, compliance, compliance backup | a majority of the signer weight | at least medium, and a value the signers left after one lost key can reach |

With medium 1, any one guardian signer can also send the account's own
payments and change its trustlines and home domain, so the guardian account
holds only the XLM its reserve and fees need and no other asset.

Two authorities cannot be named on one existing account in `multisig.json`, and
two with different policies cannot share an account at all: governance,
the guardian and the other four are three groups. A deploy setup key cannot
be a signer.

**What the contracts check.** The vault's constructor refuses four pairs of
equal addresses with `RolesNotDistinct` (6000): treasury and guardian,
treasury and governance, compliance and governance, compliance and treasury.
Test:
`contracts/async-vault/src/test/constructor.rs::the_treasury_may_not_also_be_the_guardian`.
It compares only the addresses passed to the vault. The vault's `finish_setup`
also refuses with `SetupIncomplete` unless governance is the admin of the
compliance contract and of the three identity contracts. Test:
`contracts/async-vault/src/test/identity_stack.rs::the_identity_stack_must_answer_to_the_vaults_governance`.

**What they do not check.** Every other pairing is allowed. When one account
holds two roles, one stolen key reaches both powers
([THREAT_MODEL R5](./THREAT_MODEL.md#r5-one-account-in-several-seats)).
Distinct addresses do not prove distinct keys either: two Stellar accounts can
share a signer.

| If one account holds | What you lose |
|---|---|
| Governance and guardian | If governance's keys are stolen, a separate guardian can pause the vault, which stops the clock on queued changes and buys time; governance can still lift the pause ([MONITORING_PLAN P6](./MONITORING_PLAN.md#p6-change-proposed-to-the-timelock)). With one account, nobody else can. The two also want opposite thresholds: governance a high one, the guardian a low one for speed. |
| Governance and attester | One account can loosen the oracle's limits through the timelock and then report a price inside them. |
| Manager and attester | One account chooses which requests share a price and sets that price. |
| Treasury and attester | One account sends cash to the custodian and reports what the vault is worth. |
| The share token's admin and its `compliance` role | Governance can freeze holders by itself. Granting the `compliance` role to the token's admin goes through, but a legal transfer still needs two different accounts: if one account signs as both the `compliance` holder and the admin, the call fails with `CoSignRequired` (7013). Test: `contracts/share-token/src/test.rs::one_account_cannot_co_sign_with_itself`. |

Some roles are parameters of different contracts, and nothing ties them
together:

- The share token's and the oracle's admins are not checked by the vault. If
  either is not governance, that account sets the oracle's limits and pauses
  the NAV, or pauses the token and co-signs legal transfers.
- The compliance authority's powers come from two parameters: the share
  token's `compliance_authority` and the identity registry's `compliance`. The
  vault's `roles.compliance` is a third, and the vault only compares it with
  treasury and governance. Pass the same address in all three places, or the
  vault's check says nothing about the accounts that hold the powers.
- The oracle's guardian and attester are the oracle's own constructor
  parameters, equal to the vault's guardian and attester only if you make them
  so.

### 1.4 The oracle's limits

The oracle's constructor takes `admin`, `attester`, `guardian` and a `config`
with six fields. Every report must meet them.

| Field | Controls | Bounds the contract enforces |
|---|---|---|
| `freshness_duration` | How long a report stays valid after the oracle accepts it. The attester's own `expires_at` can only shorten it | 1 s to 35 days |
| `cooldown_secs` | The shortest time between two accepted reports | At least 1 s, at most `freshness_duration` |
| `max_up_bps` | The largest rise per report, in basis points of the last price | 1 to 10,000 |
| `max_down_bps` | The largest fall per report | 1 to 10,000; 10,000 lets a fall of any size land at once |
| `min_answer` | The lowest price the oracle accepts | At least `100000000` (a millionth of an asset unit per share) |
| `max_answer` | The highest price the oracle accepts | At least `min_answer`, at most `100000000000000000000` (a million asset units per share) |

A config outside these bounds fails with `InvalidConfig` (3001), in the
constructor, in `set_config` and in a `Config` change. Test:
`contracts/nav-oracle/src/test/guards.rs::valid_config_refuses_a_config_outside_the_bounds`.
During the oracle's setup, `set_config` changes any field at once
([section 3](#3-after-setup) covers later changes).

How each field changes things:

- **Freshness.** Deposits are refused while no report is valid (`FeedNotValid`,
  6044). Make it longer than the time between two reports, with slack for a
  late one. It should also be at least the vault's notice. Otherwise a report
  can expire before the notice ends, and the requests of a sealed epoch become
  cancellable again. `health().freshness_covers_notice` shows it, but nothing
  refuses such a window. A longer window means integrators of the SEP-40 feed
  can read an older price as valid.
- **Cooldown.** It limits how fast a stolen attester key can walk the price:
  at most one capped move per cooldown. It also delays a correction. To stop a
  wrong report from pricing an epoch, do not wait for the cooldown: the
  guardian pauses the NAV, and governance clears the report (kit spec,
  [Replacing a Compromised Attester](./kit-spec.md#replacing-a-compromised-attester)).
- **Rise cap.** A report that rises by more than the cap is refused
  (`DeviationExceeded`, 3004). A real gain larger than the cap lands over
  several reports, one cooldown apart. Until then the price stays below the
  real value, and new depositors get shares too cheaply.
- **Fall cap.** The deploy script uses 10,000, so a real loss lands in one
  report. A tighter cap holds the price above a real loss for a while.
  Investors who leave in that time are paid more than their shares are worth,
  and those who stay pay for it.
- **Band.** A report outside it is refused (`NavOutOfBand`, 3002). The first
  report has no last price to compare with, so the band is its only check. It
  also catches a mistyped price. If the real price ever leaves the band, no
  report can land and pricing stops until a `Config` change, which waits for
  the timelock, moves the band.

### 1.5 The identity rules

**Required claim topics.** A claim topic is a number that you and your KYC
provider agree on. The provider signs claims on that number, and the claim
topics contract lists the numbers a wallet must hold a claim for. The
contracts give the numbers no meaning: pick one per check the fund requires,
for example `1` for "passed KYC" and `2` for "accredited investor", and write
them into your agreement with the provider. The deploy script requires topic
`1`.

- **For investors:** each topic is one more claim they need before they can
  receive shares. A wallet whose claim expires or is revoked is refused: its
  transfers stop, and a priced deposit it has not claimed turns into a cash
  exit at the next epoch's price
  ([design §8.4](./strata-product-and-architecture.md#84-request-lifecycle)).
- **For the operator:** governance adds topics. After setup, adding one waits
  for the timelock, and once it lands every holder without that claim is
  refused.
- **Limits:** the vault's `finish_setup` needs at least one topic, and a
  trusted issuer for each. Test:
  `contracts/async-vault/src/test/identity_stack.rs::finish_setup_needs_the_identity_stack_ready`.

**Trusted issuers.** Each KYC provider gets one claim issuer contract, which it
owns for good.

- **For investors:** they get their claims from one of the providers you
  trust, and onboard with them.
- **For the operator:** if a topic has only one provider and that provider's
  issuer is removed, no one can get in until another is added. The kit spec's
  [Replacing a Claim Issuer or the Registry](./kit-spec.md#replacing-a-claim-issuer-or-the-registry)
  gives the safe order of steps.
- **Limits:** the topics contract trusts an issuer only if it runs the code
  whose hash it received as `issuer_wasm` (`NotKitIssuer`, 10401). Test:
  `contracts/claim-topics/src/test/issuer_code.rs::a_trusted_issuer_must_run_the_kit_issuer_code`.
- **Left to you:** the topics contract checks the code once, when the issuer
  is added. Deploy each issuer straight from the uploaded code, and check it as
  the kit spec section above shows.

**Investor identities.** The registry deploys one identity contract per
investor from the code whose hash it received as `identity_wasm`.

- **For investors:** they onboard themselves in one transaction and pay for it
  ([section 5](#5-what-it-costs)).
- **For the operator:** keeping each identity contract alive is your task; the
  extend script keeps the uploaded code alive, not each identity.
- **Limits:** the registry links an existing identity only if it runs the same
  code (`NotKitIdentity`, 10206). Test:
  `contracts/identity-registry/src/test/onboarding.rs::attach_needs_the_kit_identity_code`.

**Compliance modules.** The kit's compliance contract starts with none, so the
share token's own checks decide: both sides of a transfer must pass the
identity verifier, and neither may be frozen. See the kit spec's
[Transfer Modes](./kit-spec.md#transfer-modes).

- **For investors:** a module can refuse more transfers between holders. It
  never stops a move into the vault or a burn, so it never stops an exit.
- **For the operator:** a rule beyond the identity checks, such as a limit,
  goes in a module. After setup, adding or removing one waits for the
  timelock.

**Protocol addresses.** The identity verifier passes the vault without any
claim, always. Governance can name other addresses it passes the same way.

- **For investors:** shares can move to and from such an address without it
  holding any claim.
- **For the operator:** name only contracts you trust to hold shares for
  verified investors. After setup, adding or removing one waits for the
  timelock.

### 1.6 The SEP-40 feed

The feed lets other contracts read the share price through the SEP-40
interface. It is optional, one per vault. Its constructor takes only the
vault, and refuses an address that does not answer as one (`NotAVault`, 9001).
Test:
`contracts/sep40-feed/src/test/constructor.rs::an_address_that_is_not_a_vault_is_refused`.
It has no admin: the vault's current governance signs its upgrades, which wait
on the vault's clock. Skip it if no integrator needs it.

### 1.7 What each constructor fixes

| Contract | Constructor parameter | Can it change later? |
|---|---|---|
| Vault | `asset`, `share_token` | No |
| Vault | `oracle` | Never during setup; through the timelock after (`VaultChange::Oracle`) |
| Vault | `roles` | Governance moves through an admin hand-over; the other roles through grants and revokes. `roles.compliance` and `roles.attester` are not stored |
| Share token | `name`, `symbol`; decimals fixed at 7 | No |
| Share token | `admin`; `compliance_authority`, the first holder of the `compliance` role; the compliance contract (`compliance`); `identity_verifier` | At once during setup; through the timelock after. Revoking the `compliance` role stays at once |
| Oracle | `admin`, `attester`, `guardian`, `config` | At once during setup; through the timelock after, except as section 3.1 says |
| Compliance contract, claim topics, identity registry, identity verifier | `admin` | Hand-over: at once during setup; through the timelock after |
| Claim topics | `issuer_wasm` | Never during setup; through the timelock after |
| Identity registry | `compliance` (the compliance authority's account), `identity_wasm` | Never during setup; through the timelock after |
| Identity verifier | `registry` | Never during setup; through the timelock after |
| Identity verifier | `topics` | At once during setup; through the timelock after |
| Claim issuer | `owner` (the KYC provider) | No |
| SEP-40 feed | `vault` | No |

#### Values with no setter during setup

Five values have no setter during setup: the vault's `oracle`, the claim
topics' `issuer_wasm`, the identity registry's `compliance` and
`identity_wasm`, and the identity verifier's `registry`. The vault's `asset`
and `share_token` never change at all. Check each one before you deploy. Each
contract can bind to a vault only once, during its own setup, so a contract
already bound to a vault cannot move to a new one.

| Value | What a wrong value does | What it costs to fix |
|---|---|---|
| Vault `oracle` | The vault's `finish_setup` refuses with `SetupIncomplete`: an oracle not bound to this vault, or one that does not answer as a feed, fails `oracle_bound` or `feed_answers`. The vault's setup never closes, so the timelock change never becomes available | A new vault, and new copies of every contract already bound to the old one |
| Vault `share_token` | `token_bound` fails, and the vault's setup never closes | As for the oracle |
| Vault `asset` | Another token with 7 decimals passes every check, and the vault runs on it for good. Any other wrong value fails `decimals_match` or `addresses_distinct` | As for the oracle |
| Identity verifier `registry` | `identity_ready` is false, so the vault's `finish_setup` refuses | Either replace the verifier (steps below), or close the verifier's own setup and propose a `Registry` change: it waits one timelock delay on the vault's clock, which runs while the vault's setup is still open |
| Claim topics `issuer_wasm` | Every kit issuer fails `NotKitIssuer`, so no topic gets a trusted issuer, `identity_ready` is false and the vault's `finish_setup` refuses | Deploy a new topics contract with the right hash and wire it as in section 2: bind it to the vault, list the topics and issuers, have each provider allow its key on it, and close its setup. Point the verifier at it with `set_claim_topics_and_issuers`, at once while the verifier's setup is open. Or fix the hash through the timelock (steps below): one delay |
| Identity registry `compliance` | The wrong account lists, delists and vetoes wallets. The vault's setup does not check it | Close the registry's own setup and propose a `Compliance` change: one delay, during which the wrong account keeps those powers. Or deploy a new registry, bind it to the vault, and replace the verifier with one that reads it (steps below) |
| Identity registry `identity_wasm` | Investors' identities are deployed from that code, so onboarding fails or runs the wrong code. The vault's setup does not check it | As for the registry's `compliance`, with an `IdentityWasm` change |

Read the vault's `asset()`, `share_token()` and `oracle()` right after you
deploy it, before you bind anything to it. A mistake found then costs only a
new vault.

**Replacing the identity verifier.** Identity readiness needs the registry to
name the verifier, and the registry was bound to the old one in section 2. Do
these steps in order:

1. Deploy a new verifier with the right registry and the same topics contract.
2. Bind it to the vault with its `bind_vault`.
3. Bind the registry to it with the registry's `bind_verifier`.
4. Point the share token at it with the token's `set_identity_verifier`.
5. Close the new verifier's setup with its `finish_setup`.

Steps 3 and 4 take effect at once only while the registry's and the token's
own setups are open. Once the registry's setup is closed, step 3 is a
`Verifier` change on the registry, which waits one delay. Once the token's
setup is closed, step 4 is an `IdentityVerifier` change on the token, which
also waits one delay. That change is refused if the new verifier does not pass
the vault (`VerifierRefusesVault`, 7018).

**Fixing the topics' `issuer_wasm` through the timelock.** Adding a trusted
issuer needs its topics to be listed already. So:

1. Add the topics with `add_claim_topic` while the topics contract's setup is
   open, or plan to queue them in step 3.
2. Close the topics contract's setup with its `finish_setup`.
3. Propose the missing topics, the new hash and the issuers together.
4. One delay later, apply them in this order: the topics, then the hash, then
   the issuers.
5. Each provider whose signing key is not allowed yet calls its issuer's
   `allow_key`, naming this topics contract. It works only for a topic the
   topics contract now trusts the issuer on.

## 2. During setup

The order of the calls is in the kit spec's
[§4](./kit-spec.md#4-deployment-runbook-summary). Unless this section says
otherwise, governance makes each call, and it takes effect at once while the
contract's setup is open.

First, bind the contracts together:

1. Bind each contract to the vault with its `bind_vault`: the share token, the
   oracle, the compliance contract, the claim topics, the identity registry
   and the identity verifier. A contract binds once, during its own setup, and
   the binding can never be undone or moved: a second call fails with that
   contract's `SetupClosed`. Test:
   `contracts/claim-topics/src/test/changes.rs::a_second_vault_or_a_late_vault_is_refused`.
   From then on the contract's timelocked changes wait on the vault's clock.
   Binding the identity verifier also makes the vault a protocol address for
   good.
2. Bind the identity registry to the identity verifier with the registry's
   `bind_verifier`. Unlike the vault binding, it can be called again while the
   registry's setup is open; after that it changes only through the timelock.
3. Bind the share token to the compliance contract with the compliance
   contract's `bind_token`.

Then set the vault's values:

| Value | Call | Default | Bounds and error | Refusal test |
|---|---|---|---|---|
| Custodian | `set_custodian` | None; required | Not the vault (`InvalidCustodian`, 6075) | `contracts/async-vault/src/test/treasury.rs::setting_the_vault_as_its_own_custodian_is_refused` |
| Notice | `set_notice` | 0 | At most 30 days (`NoticeTooLong`, 6045); at most the timelock delay (`NoticeAboveUpgradeDelay`, 6061) | `contracts/async-vault/src/test/notice.rs::a_notice_beyond_the_maximum_is_refused`; `contracts/async-vault/src/test/notice.rs::a_notice_above_the_upgrade_delay_is_refused` |
| Minimum epoch duration | `set_min_epoch_duration` | None | 1 to 30 days (`InvalidAmount`, 6007) | `contracts/async-vault/src/test/sealing.rs::the_minimum_stays_between_one_and_thirty_days` |
| Deposit cap | `set_deposit_cap` | None (no cap) | Not negative (`InvalidAmount`, 6007) | `contracts/async-vault/src/test/deposit_cap.rs::negative_cap_rejected` |
| Wind-down delay | `set_wind_down_delay` | 7 days | 7 to 90 days (`WindDownDelayTooShort`, 6069; `WindDownDelayTooLong`, 6053) | `contracts/async-vault/src/test/wind_down.rs::a_delay_below_the_minimum_is_refused`; `contracts/async-vault/src/test/wind_down.rs::the_delay_cannot_exceed_the_maximum` |

The timelock delay is 7 days during setup and cannot change until setup
closes: there is no direct setter, and `propose_change` is refused while setup
is open (`SetupOpen`, 6064). Test:
`contracts/async-vault/src/test/setup.rs::nothing_is_proposed_during_setup`. So
the notice can be at most 7 days at launch.

### 2.1 Custodian

- **Controls:** the only address the treasury can send free reserve to. The
  custodian sends it back through `fund`, which anyone may call.
- **For investors:** where their money goes off chain.
- **For the operator:** required: the vault's `finish_setup` refuses without
  one. After setup, a new custodian waits for the timelock.
- **Left to you:** the contracts check only that the custodian is not the vault
  itself. They do not check that it is the account you meant, or that it can
  hold the asset.

### 2.2 Notice

- **Controls:** how long a sealed epoch waits before it can be priced. It is
  fixed for each epoch when that epoch is sealed. Pricing also needs a report
  the oracle accepted after the seal, so the real wait is the longer of the
  notice and the time to the next report.
- **For investors:** the shortest time between the cut-off and the price. It
  does not keep cancellation open: once a report accepted after the seal is
  valid, the epoch's requests can no longer be cancelled, even while the
  notice runs.
- **For the operator:** a known gap after the cut-off to value the fund, raise
  the cash leavers will be owed, and check the report before it prices
  anything. If the attester reports early in the notice, the rest of it is a
  window in which the guardian can pause the NAV.
- **Why it is capped by the timelock delay:** a change proposed after an epoch
  is sealed can never land before that epoch can be priced.

### 2.3 Minimum epoch duration

- **Controls:** once the open epoch has been open this long, anyone may seal
  it. The manager may seal at any time. The first epoch counts from the end of
  setup.
- **For investors:** if the manager stops sealing, anyone can seal the epoch
  once it has been open this long, and its price follows after the notice.
  With none set, only the manager seals, and a new manager waits for the
  timelock: at least 7 days.
- **For the operator:** set it above your longest normal epoch, holidays
  included, so an outsider seals only once you have really stopped. Once the
  minimum has run, an outsider may pick the moment of the seal
  ([THREAT_MODEL R8](./THREAT_MODEL.md#r8-the-manager-stops-sealing-or-picks-the-moment)).
- **Left to you:** `finish_setup` does not require it.
  `health().min_epoch_duration_set` shows whether it is set. After setup it
  changes only through the timelock, in both directions.

### 2.4 Deposit cap

- **Controls:** the most deposited capital the vault takes. A deposit request
  that would pass it is refused (`DepositCapExceeded`, 6062). Deposited capital
  counts money in and out, not gains or losses; the kit spec's
  [Supply and Capital Figures](./kit-spec.md#supply-and-capital-figures)
  defines it.
- **For investors:** a request may be refused while the vault is full.
- **For the operator:** a way to grow slowly. It changes at once in both
  directions, also after setup, so set it before setup closes if deposits must
  never open without it.
- **Left to you:** the cap is vault-wide. There is no cap per investor.

### 2.5 Wind-down delay

- **Controls:** the time between a wind-down proposal and the earliest moment
  anyone can start it. While a wind-down is proposed, new deposits are refused
  (`WindDownAlreadyProposed`, 6048) and exits go on as usual. Once it starts,
  holders are paid pro rata in rounds, with no price.
- **For investors:** their warning, and the time they have to leave at a price.
- **For the operator:** the time to bring cash back from the custodian.
- **After setup:** raising it is at once; lowering it waits for the timelock.

### 2.6 The share token's roles

- The vault must be the only holder of the token's `manager` role, which mints,
  burns and moves escrowed shares. The vault's `finish_setup` checks it.
- Grant the token's `compliance` role to a second, cold account before the
  token's `finish_setup`. Lifting a freeze needs a `compliance` holder, and
  after setup a new one waits for the timelock. The last holder cannot
  renounce the role
  (`LastComplianceHolder`, 7019; test:
  `contracts/share-token/src/test.rs::the_last_compliance_holder_cannot_renounce`),
  but governance can still revoke it at once. No contract requires the second
  holder; the deploy script checks that the role has two holders.

### 2.7 Closing setup

1. Close the setup of the share token, the three identity contracts, the
   compliance contract and the oracle. Each refuses until it is bound to the
   vault, and the registry until it is bound to its verifier (the binding
   steps at the start of this section).
2. Close the vault's setup with `finish_setup`. It refuses with
   `SetupIncomplete` (6067) until every wiring check passes, and with
   `AdminTransferPending` (6074) while an admin hand-over offered during setup
   is open. `health()` shows which check fails; the kit spec's
   [Health View](./kit-spec.md#health-view) lists them.
3. The attester posts the first report. Deposits are refused until a report is
   valid. Test:
   `contracts/async-vault/src/test/deposit.rs::a_deposit_is_refused_before_the_first_report`.

## 3. After setup

### 3.1 What still changes at once

| Change | Who | Call |
|---|---|---|
| Raise the notice, up to the timelock delay and 30 days | Governance | Vault `set_notice` |
| Raise the wind-down delay, up to 90 days | Governance | Vault `set_wind_down_delay` |
| Set, raise, lower or remove the deposit cap | Governance | Vault `set_deposit_cap` |
| Shorten the oracle's freshness window and change nothing else; it must stay at least the cooldown | Governance | Oracle `set_config` |
| Pause the vault or the NAV | Guardian | Vault `pause`; oracle `pause_nav` |
| Unpause the vault, lift the NAV pause, clear the stored report while the NAV is paused | Governance | Vault `unpause`; oracle `set_nav_paused`, `clear_latest` |
| Pause or unpause transfers between holders | Governance | Share token `pause`, `unpause` |
| Revoke the vault's `treasury` or `guardian`, the oracle's `attester` or `guardian`, the token's `compliance` role | Governance | `revoke_role` |
| Propose or cancel a wind-down | Governance | Vault `propose_wind_down`, `cancel_wind_down_proposal` |
| Freeze a holder; list, delist or veto a wallet; lift a veto | Compliance | Share token and identity registry |
| Allow or remove a signing key; revoke a claim | KYC provider | Its claim issuer |

Tests: `contracts/async-vault/src/test/governance.rs::raising_the_notice_is_instant_and_lowering_waits`,
`contracts/async-vault/src/test/governance.rs::the_deposit_cap_stays_instant_both_ways`,
`contracts/nav-oracle/src/test/governance.rs::a_shorter_freshness_window_stays_instant_after_setup`,
`contracts/async-vault/src/test/governance.rs::revoking_treasury_or_guardian_stays_instant`,
`contracts/async-vault/src/test/controls.rs::the_token_admin_pauses_transfers_at_once_after_setup`.

[MONITORING_PLAN P8](./MONITORING_PLAN.md#p8-settings-that-act-at-once) lists
the events these changes publish.

### 3.2 What waits for the timelock

Some of these also have a direct call. After setup, that call is refused with
the contract's `UseTimelock` error: 6065 on the vault, 3015 on the oracle,
7005 on the share token.

| Contract | Changes that wait |
|---|---|
| Vault | Code upgrade; the timelock delay; the custodian; lowering the notice; lowering the wind-down delay; the minimum epoch duration, either way; granting any role; revoking `manager`; an admin hand-over; the oracle address |
| Share token | Code upgrade; granting any role; revoking `manager`; an admin hand-over; the compliance contract; the identity verifier |
| Oracle | Code upgrade; granting a role; an admin hand-over; every config change except a shorter freshness window |
| Compliance contract | Adding or removing a module; binding or unbinding a token; an admin hand-over |
| Claim topics | Adding or removing a topic; adding, removing or updating a trusted issuer; the issuer code hash; an admin hand-over |
| Identity registry | The identity code hash; the verifier; the compliance authority; an admin hand-over |
| Identity verifier | Adding or removing a protocol address; the registry; the topics contract; an admin hand-over |
| SEP-40 feed | Code upgrade |

Tests:
`contracts/async-vault/src/test/governance.rs::the_custodian_changes_through_the_timelock`,
`contracts/async-vault/src/test/governance.rs::grants_and_manager_revokes_wait_for_the_timelock`,
`contracts/async-vault/src/test/sealing.rs::after_setup_the_minimum_changes_only_through_the_timelock`,
`contracts/nav-oracle/src/test/governance.rs::only_a_shorter_freshness_window_is_instant`,
`contracts/share-token/src/test_governance.rs::rule_and_verifier_swaps_wait_after_setup`.

How the queue behaves:

- The bounds of a change are checked when it is proposed and again when it is
  applied. A new custodian can never be the vault; a new oracle must be bound
  to this vault and answer as a feed (`FeedNotBound`, 6072; test:
  `contracts/async-vault/src/test/oracle_swap.rs::a_contract_that_is_not_a_feed_is_refused_when_proposed_and_when_applied`).
- A change waits the delay that stood when it was proposed, plus any time the
  vault spends paused. It cannot be applied while the vault is paused.
- A change whose delay is now shorter than the notice never lands
  (`UpgradeDelayBelowNotice`, 6059). Test:
  `contracts/async-vault/src/test/governance.rs::a_change_shorter_than_a_raised_notice_never_lands`.
  Raising the notice above an old delay therefore kills the changes queued
  with it.
- Only one code change waits at a time on a contract that has upgrades
  (`UpgradeProposalExists`, 6055, on the vault, where a change of the delay
  counts too; `UpgradeAlreadyPending` on the others). At most 16 changes wait
  at once on each contract (`TooManyPendingChanges`). Test:
  `crates/strata-timelock/src/test/queue.rs::the_queue_holds_at_most_max_pending`.
- During a wind-down, almost nothing timelocked lands. The exceptions are a
  grant of the token's `compliance` role and the removal of a compliance
  module, a claim topic, a trusted issuer or a protocol address.

**The timelock delay itself.** Change it with an `UpgradeDelay` change, which
waits the current delay. It must stay between 7 and 90 days
(`UpgradeDelayTooShort`, 6058; `UpgradeDelayTooLong`, 6060) and at least the
notice (`UpgradeDelayBelowNotice`, 6059). Tests:
`contracts/async-vault/src/test/upgrade.rs::a_delay_below_the_minimum_is_refused`,
`contracts/async-vault/src/test/upgrade.rs::a_delay_above_the_maximum_is_refused`,
`contracts/async-vault/src/test/upgrade.rs::a_delay_below_the_standing_notice_is_refused`.
A longer delay gives investors more warning before code, roles, the custodian
or the oracle change, and makes a fix slower. Choose one longer than your
longest normal epoch plus the notice: then a holder who asks to leave on the
day a change is proposed is priced before it lands.

### 3.3 Replacing an authority

| Authority | Remove | Add |
|---|---|---|
| Governance | Never removed, only handed over | An admin hand-over on each contract it administers, each waiting for the timelock. The new account must accept within 120,960 ledgers, about 7 days. If it does not, the offer lapses, the old admin stays, and a new hand-over waits the full delay again |
| Guardian | At once, on the vault and the oracle | Grant waits |
| Treasury | At once | Grant waits |
| Attester | At once, on the oracle | Grant waits. Follow the kit spec's [Replacing a Compromised Attester](./kit-spec.md#replacing-a-compromised-attester) |
| Compliance | At once on the share token; through the timelock on the registry | Grant on the token waits; a new registry compliance authority waits |
| Manager | Waits | Waits |

A stolen compliance key keeps its registry powers until the change of the
registry's compliance authority lands, at least 7 days. Revoking it on the
share token at once stops its freezes and legal transfers, and the second
holder (section 2.6) keeps freezes liftable meanwhile.

### 3.4 What never changes

- The vault's asset and share token.
- The share token's name, symbol and decimals.
- The owner of a claim issuer and of an investor identity.
- The SEP-40 feed's vault.
- Each contract's bound vault: `bind_vault` works once, during setup.
- The floors and ceilings the contracts enforce, such as the 7-to-90-day range
  of the timelock delay or the oracle's largest allowed `max_answer`. They are
  constants compiled into the code. The values you choose inside them, such as
  the oracle's band and caps, change as sections 3.1 and 3.2 say.

No call changes these. A code upgrade could, on the four contracts that have
one: the vault, the share token, the oracle and the SEP-40 feed. It waits for
the timelock like any other change. The compliance contract, the claim topics,
the identity registry, the identity verifier, the claim issuer and the
investor identity have no upgrade: governance replaces them instead, through
the changes in section 3.2.

## 4. Worked configurations

Two examples. Both use USDC, keep the five authorities in separate multisig
accounts, give the manager its own key and add a second compliance holder. The
numbers show the reasoning; they are not a recommendation for a particular
fund.

### 4.1 A fund priced every business day

A fund of short-term debt. The manager seals at 16:00 UTC each business day;
the administrator reports the NAV by 18:00 UTC.

| Value | Setting | Why |
|---|---|---|
| Deposit asset | USDC's Stellar Asset Contract | 7 decimals, like the share token |
| Notice | 4 hours (`14400`) | The report lands about two hours after the cut-off; the two hours left before pricing let the guardian pause the NAV if it is wrong |
| Minimum epoch duration | 5 days (`432000`) | Longer than the longest normal epoch, Friday to Tuesday after a holiday Monday, so an outsider seals only once the manager has stopped |
| `freshness_duration` | 5 days (`432000`) | Friday's report keeps deposits open until Tuesday's after a holiday Monday, with a day's slack |
| `cooldown_secs` | 12 hours (`43200`) | One report a day fits; with the rise cap, a stolen attester key lifts the price by at most about 2% a day |
| `max_up_bps` | `100` (1%) | Far above a normal day's move for this fund, and low enough to stop a mistyped rise |
| `max_down_bps` | `10000` | A real loss lands in one report, so leavers are not paid more than their shares are worth |
| `min_answer` | 0.10 (`10000000000000`) | A tenth of the launch price of 1.00: catches a mistyped fall of more than 90% and still lets a large real loss land |
| `max_answer` | 10.00 (`1000000000000000`) | Ten times the launch price; rises are capped per report anyway |
| Deposit cap | 1,000,000 USDC (`10000000000000`) | Limits exposure while the operation is new; governance raises it at once |
| Wind-down delay | 14 days (`1209600`) | About ten business-day exits at NAV before the pro-rata rounds start |
| Timelock delay | 7 days, the default | Longer than the longest normal epoch plus the notice, so a holder who asks to leave when a change is proposed is priced before it lands |

### 4.2 A fund priced weekly

A private credit fund valued as of each Friday's cut-off and priced the next
Monday. Shares launch at 100 USDC.

| Value | Setting | Why |
|---|---|---|
| Deposit asset | USDC's Stellar Asset Contract | 7 decimals, like the share token |
| Notice | 3 days (`259200`) | Friday's cut-off is priced on Monday: three days to value the loans and raise the cash leavers are owed. At launch it cannot exceed the 7-day delay |
| Minimum epoch duration | 9 days (`777600`) | An outsider seals only once the manager has missed a weekly cut-off by two days; the price follows after the 3-day notice |
| `freshness_duration` | 10 days (`864000`) | A weekly report stays valid three days past the next one, so deposits stay open across a late report |
| `cooldown_secs` | 2 days (`172800`) | One report a week, with room for a correction; with the rise cap, a stolen attester key lifts the price by at most 3% every two days |
| `max_up_bps` | `300` (3%) | Above a normal week's gain; a larger real gain lands over several reports |
| `max_down_bps` | `10000` | A real loss lands in one report |
| `min_answer` | 10.00 (`1000000000000000`) | A tenth of the launch price of 100.00 |
| `max_answer` | 1,000.00 (`100000000000000000`) | Ten times the launch price |
| Deposit cap | None | The strategy has no size limit at launch; governance can set one at once later |
| Wind-down delay | 60 days (`5184000`) | The loans take weeks to sell; holders get about eight weekly exits at NAV first |
| Timelock delay | 14 days (`1209600`), proposed after setup | Longer than one weekly epoch plus the notice (10 days); the change itself waits the first 7 days |

## 5. What it costs

An estimate of mainnet costs made on 2026-11-30, from the resources the
contracts used on testnet and mainnet's fee settings that day. Amounts are in
XLM; dollar figures use that day's price of US$0.1222 per XLM.

Each contract's code and data are stored as ledger entries, and each entry has
a lifetime. Someone must extend an entry's lifetime before it runs out, and
pays rent when they do. The kit spec's
[§5](./kit-spec.md#5-storage-lifetime-ttl-policy) explains how; any funded
account can run the extend script.

| Item | XLM | About US$ | Paid by |
|---|---|---|---|
| Deploy: 10 code uploads, 9 contract creations, 23 setup calls | 330.19 | 40 | The deployer, governance and the KYC provider |
| Rent on all code and data after the deploy, per day | 2.75 | 0.34 | Whoever extends the entries' lifetimes |
| The same, per year | 1,004 | 123 | Whoever extends the entries' lifetimes |
| Onboarding one investor | 0.171 | 0.02 | The investor |
| One deposit, request to claim | 0.065; 0.204 for the first deposit into a new vault | 0.01; 0.02 | The investor |

Almost all of the deploy is code rent: each upload pays for its code's first
120 days. The rent figures assume every entry is kept alive. A new investor
account also needs reserves, which are not fees: 1 XLM of minimum balance and
0.5 XLM for its USDC trustline.

These figures move with the network's rent rate, which follows the size of the
ledger's state. On 2026-11-30 the rate sat at its floor. The deploy and the
rent rise in proportion to it: at 2.8 times the rate, the deploy would cost
about 924 XLM. Estimate again before you deploy.

## 6. Setting these values in this repository

The deploy script in [`scripts/harness`](../scripts/harness/README.md) sets the
values for each network, the local network, testnet and mainnet, in these
files:

- [`scripts/harness/lib/network.ts`](../scripts/harness/lib/network.ts): the
  share token's name and symbol, the oracle's config and the vault's notice
  and minimum epoch duration, per network. Testnet and mainnet use a one-hour
  freshness window, a one-minute cooldown, a notice of twice the cooldown and
  a one-day minimum epoch duration. These suit a test run, not a fund.
- [`scripts/harness/deploy.ts`](../scripts/harness/deploy.ts): which account
  fills each constructor parameter, the custodian and the second compliance
  holder included. On the local network and testnet, those accounts are the
  harness's own test accounts.
- [`scripts/harness/mainnet.json`](../scripts/harness/mainnet.json): on
  mainnet, the deposit asset, the address of every role (the custodian and the
  second compliance holder included), the owner who takes the contracts over,
  and the address that receives the setup accounts' leftover XLM. The
  [Deployment Runbook](./DEPLOYMENT_RUNBOOK.md#26-the-configuration-file)
  describes each field.
- [`scripts/harness/lib/claims.ts`](../scripts/harness/lib/claims.ts): the one
  claim topic the deploy requires.

The deploy sets no deposit cap and leaves the wind-down delay and the timelock
delay at 7 days. It adds no compliance module. On the local network and
testnet, it gives each of its accounts one key and stops if two accounts share
a key. On mainnet it holds only its two setup keys. The roles are addresses
you choose, and two roles may share one, except the pairs the vault and the
deploy refuse
([Deployment Runbook](./DEPLOYMENT_RUNBOOK.md#26-the-configuration-file)).

[`environments.toml`](../environments.toml) can deploy the contracts for local
development, but it cannot wire them or close their setup, so its vault
refuses deposits with `SetupOpen`.
