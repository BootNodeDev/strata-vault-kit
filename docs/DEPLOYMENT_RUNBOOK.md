# Deployment Runbook

This runbook deploys the kit to Stellar testnet and to mainnet, hands a
mainnet deployment over to its owner, and keeps it running. Read the
[Configuration Guide](./CONFIGURATION.md) and do the
[Integration Quickstart](./INTEGRATION_QUICKSTART.md) first. This document
does not repeat them.

**Before you plan a fund:** this kit onboards demonstration wallets only.
Taking real investors needs a KYC signing service, which is outside the kit's
tooling ([section 6](#6-onboarding-real-investors)).

**Conventions.** Run every command from the root of your clone. Replace each
value in angle brackets, brackets included. Commands that sign take
`--source-account <identity name>` for a key the Stellar CLI holds; for a
Ledger, give the account's `G...` address as `--source-account` and add
`--sign-with-ledger`. The deploy, the hand-over, the claims command,
`multisig` and `extend` refuse any argument they do not know before they read
or send anything, so a mistyped `--dry-run` never runs for real. The `stellar` commands for mainnet
use two shell variables:

```sh
RPC=https://soroban-rpc.mainnet.stellar.gateway.fm
PASS="Public Global Stellar Network ; September 2015"
```

**Which RPC each command uses.** The `stellar` commands here use `$RPC`. The
deploy, the hand-over and the claims command use `HARNESS_RPC_URL`, or the
same default when it is unset. The keep-alive reads `rpc-url` under
`[production.network]` in `environments.toml`. The default is a public
service run by a third party, one of the providers Stellar's documentation
lists. Choose your provider deliberately, and set all three to it.
`environments.toml` is tracked, so commit that change before the dry run: a
mainnet deploy refuses uncommitted changes. On mainnet, the deploy, its dry
run, the hand-over, the claims command and `extend` first check that the RPC
serves mainnet, so a wrong RPC left in the shell or the file is refused before
anything is read.

**What has been tested, and what has not:**

- The README's [deployed addresses](../README.md#deployed-addresses) come
  from a testnet deploy made before the mainnet tooling; the mainnet tooling
  has not run on testnet.
- On a new local network, the final code passed the whole local sequence: the
  deploy, the happy path, the SEP-40 scenario, the guards, the wind-down and
  `npm run test:handover`, which covers the hand-over, the claims command, a
  renewal and a report posted mid-hand-over, with a test key as the owner.
  `extend` ran there too.
- The mainnet deploy's own steps (the dry run, the deployer's funding, the
  issuer's flags, the deployer's merge) are tested against fake chains only.
- Nobody has signed the owner's transactions with a real wallet or a hardware
  wallet, and nothing has run on mainnet: its fees, its rent, how long its RPC
  keeps events and its rate limits are untried. A claim renewed after its 365
  days have run out is tested in unit tests only. The first hand-over with a
  real wallet will be yours.
- The Stellar CLI commands this runbook writes out for the deposit asset
  (2.6), creating an account (4.2), the contract calls (4.4, 4.6, 5.1, 9.2),
  multisig (section 8) and restoring entries (10.4) were checked only against
  the help of `stellar` 27.0.0 and the contracts' interfaces. They have not
  been run. Run the testnet drill in 8.4 before you touch a mainnet authority.

## Terms

- **Setup.** A contract's first phase. While it is open, its admin's changes
  take effect at once; `finish_setup` closes it for good
  ([Configuration Guide](./CONFIGURATION.md#terms-used-here)).
- **Offer.** An admin's `transfer_admin_role`, naming the next admin. That
  address takes the role with `accept_admin_transfer` before the offer runs
  out.
- **Timelock.** After setup, most admin changes are proposed first and wait
  the vault's delay, 7 days at launch, before they apply.
- **Epoch.** A batch of deposit and redemption requests priced together. The
  manager seals it, or anyone once it has been open for the minimum epoch
  duration
  ([design §8.4](./strata-product-and-architecture.md#84-request-lifecycle)).
- **NAV** and **report.** The net asset value per share. The attester reports
  it to the oracle with `attest`, and a report stays valid for the oracle's
  freshness window
  ([Configuration Guide §1.4](./CONFIGURATION.md#14-the-oracles-limits)).
- **Topic** and **claim.** A topic is a check a wallet must pass; the kit
  requires one, KYC, topic 1. A claim is a signed statement that a wallet
  passed it
  ([design §8.6](./strata-product-and-architecture.md#86-identity-and-compliance)).
- **Trustline.** What a Stellar account opens before it can hold an asset
  other than XLM.
- **Base reserve.** 0.5 XLM. An account must keep two of them, plus one for
  each trustline, extra signer or other subentry
  ([Stellar docs](https://developers.stellar.org/docs/learn/fundamentals/lumens)).
- **Stroop.** 0.0000001 XLM. The Stellar CLI takes XLM amounts in stroops.

### Who is who

| Word | What it means here |
|---|---|
| Operator | The person who runs the harness commands. Their machine holds the clone and, from the dry run to the end of the hand-over, the setup key file |
| Setup key | The `governance` key the harness makes on mainnet, in `.env.keys.mainnet`. Admin of seven contracts from the deploy to the hand-over |
| `governance` | Three things. The setup key's account during the deploy; the role that administers the seven contracts; and, after the hand-over, the `owner` account, which then holds that role |
| Owner | Your account named `owner` in `mainnet.json`. It takes the seven contracts over and becomes governance |

With three people: the operator holds the clone and the setup key file; a
second person keeps the file's backup (4.1); the owner holds the owner's
wallet. In the layout of 2.5 the owner's wallet is wallet 1, kept cold, and it
must still sign the fourteen hand-over transactions, each `allow_key` of the
claims command (as `kyc-provider`), and every later governance call.

## The mainnet path

The whole path on one page. Each step links to its section.

| Step | Who, and with which key or wallet | Where, and how long | XLM | It worked when |
|---|---|---|---|---|
| 1. [Decide the values, the roles, the asset, and the share token's name and symbol](#21-decide-the-values) | The operator, with the fund's decision makers. The name and symbol can never change after the deploy | The operator's clone. Days | None | `mainnet.json` and `lib/network.ts` hold your values, committed |
| 2. [Choose the commit and build](#22-the-commit-the-tools-and-the-build) | The operator | Git, Node.js and Docker (container build). Minutes | None | CI built that commit green, and `build:reproducible --compare` installs matching Wasm |
| 3. Rehearse: [the hand-over scenario](#what-can-be-rehearsed-and-where) on a local network; on testnet [a deploy](#3-deploy-to-testnet), [the owner's signing](#44-rehearse-the-owners-signing), [the multisig drill](#84-rehearse-it-on-testnet-first), [a keep-alive run](#102-keep-alive) | The operator, the owner, each authority's signers | A local network and testnet. Hours to days, before the mainnet deploy | Testnet XLM, free | Each rehearsal passes or lands as its section says |
| 4. [Dry run](#41-the-dry-run) | The operator. The first run creates the setup key file | The same machine. Minutes | None | No problem listed but the deployer's shortfall |
| 5. [Set up guardian, treasury, attester, compliance and compliance-backup as multisigs](#8-making-each-authority-a-multisig) | Each authority's signers; the operator runs the command, with each master key's secret if the account exists | Mainnet. Hours. After the dry run, which creates the setup keys it checks signers against | 0.5 more minimum balance per extra signer; a funder for each `"create"` | `npm run multisig -w scripts/harness -- verify --network mainnet` lists no problem for these five (governance stays listed until step 12), and the dry run no longer lists them as not ready |
| 6. [Back up the setup key file](#back-up-the-setup-key-file-now) | The operator, and a second person who keeps the backup | Offline. Minutes, before any XLM is sent | None | The copy matches the file byte for byte |
| 7. [Pay the deployer](#42-pay-the-deployer) | Whoever funds the deploy, from any wallet | Minutes | 350 (2.7) | The dry run ends `ready: the deploy would start now` |
| 8. [Deploy](#43-the-deploy) | The operator, with the setup keys | The same machine. Not measured on mainnet; under six minutes on testnet | Paid by the deployer | The last line merges the deployer's leftover into `leftoverTo` |
| 9. [Commit the deploy's two records](#43-the-deploy) and back up `deployed.mainnet.json` | The operator | Minutes | None | `git status` no longer lists them |
| 10. [Hand-over](#45-the-hand-over) | The operator runs the command with the setup key; the owner signs fourteen transactions | Both at once, possibly in different places. Within about 7 days of step 8. The tool and a local network take about a minute; the owner's signing is the rest (4.5) | Fees only (2.7) | The command reports every contract under the owner, then merges the governance account, and the deployer if it still exists, into `leftoverTo` |
| 11. [Delete the setup key file](#45-the-hand-over) and its copies | The operator, and whoever keeps the backup | Minutes | None | `deleted .env.keys.mainnet` |
| 12. [Make governance a multisig](#81-multisig-and-the-hand-over-which-first) | The owner's signers | Mainnet. Hours | 0.5 more minimum balance per extra signer | `npm run multisig -w scripts/harness -- verify --network mainnet` passes, for all six |
| 13. [Set the deposit cap and the wind-down delay](#46-after-the-hand-over-the-deposit-cap-and-the-wind-down-delay), if you want them | The owner, as governance | Minutes | Fees only | `deposit_cap()` and `wind_down_delay()` read back your values |
| 14. [Onboard the demonstration wallets](#47-demonstration-wallets), if any | The operator runs the command; `kyc-provider` signs one `allow_key`; each wallet's holder signs its own transaction | Operator and `kyc-provider` together for up to 30 minutes; each holder within a week | Reserves and a fee (2.7) | The command reads each wallet as accepted |
| 15. [First report](#51-the-first-report) | The attester | When the fund is ready to take deposits | Fees only | `health()` shows `feed_valid` true |
| 16. [Checks](#52-the-checks) | Anyone, with any existing account | Minutes | None | Every `health()` flag as expected |
| 17. [Keep-alive and watching](#10-running-it-afterwards) | A person you name for each | Keep-alive every 30 days; watching all the time | Rent (2.7) | `extend` prints each entry's new end of life |

**Who must be present at the same time:**

- Step 10. The operator runs the command; the owner signs each printed
  transaction within 30 minutes. The command builds each transaction only
  after the previous one has landed, so the fourteen signatures come one at a
  time. Book a session with the operator and the owner together. The owner can
  be elsewhere: the command prints a Stellar Lab link and the transaction
  itself, and the operator passes them on.
- Step 14. The operator and `kyc-provider`, for one `allow_key`, which is valid
  for 30 minutes.

**What can be days apart, and the limits:**

- Steps 1 to 7 come before the deploy and can be spread out; take step 6
  before step 7. Finish the rehearsals (step 3) before you deploy: step 10 must
  start within about 7 days of step 8, because the hand-over reads the
  deploy's events and an RPC keeps them for about that long. The offers it
  makes last about 7 days too.
- From step 8 to the end of step 10, change nothing on the set and post no
  report.
- A demonstration wallet's transaction stays valid for a week.
- After step 15, the attester must report again before each report expires,
  or deposits close.

### What can be rehearsed, and where

| What | Where | Status |
|---|---|---|
| The deploy | Testnet: the same script, with test values, and it closes setup itself | Has run |
| The dry run | Mainnet only. It sends nothing | Run it as often as you like |
| The hand-over and the claims command | A local network only, in `npm run test:handover`. Testnet refuses both | Passes on a local network, with a test signer |
| Signing with the owner's real wallet | A throwaway contract call on testnet (4.4) | Yours to do |
| Multisig accounts | A testnet drill (8.4) | Yours to do |
| The keep-alive | A local network, or testnet with `--env staging` | Ran on a local network |

**To run the hand-over scenario yourself,** start a local network with Docker
and deploy to it, as the README's
[Integration & On-Chain Tests](../README.md#integration--on-chain-tests)
shows, then run
`HARNESS_NETWORK=local npm run test:handover -w scripts/harness`. It deploys a
throwaway set of its own and hands it over to a test key. It does not cover a
real wallet's signature, a hardware wallet, a person signing within 30
minutes, a real asset, or mainnet's fees, rent, event retention and rate
limits.

The first hand-over with a real wallet will be on mainnet. If it stops
part-way, every setup that has not closed stays open and the vault takes no
deposit (`SetupOpen`). Run the command again and it carries on from what the
chain shows. The worst case is a new deploy (2.7). Until the hand-over ends,
whoever holds the setup key file controls the whole set.

Nobody has signed these contract calls with a hardware wallet. A device may
need a setting turned on before it signs contract calls; the throwaway
rehearsal in 4.4 is how to find out.

## Contents

1. [Testnet and mainnet at a glance](#1-testnet-and-mainnet-at-a-glance)
2. [Before you start](#2-before-you-start)
3. [Deploy to testnet](#3-deploy-to-testnet)
4. [Deploy to mainnet](#4-deploy-to-mainnet)
5. [The first report and the live checks](#5-the-first-report-and-the-live-checks)
6. [Onboarding real investors](#6-onboarding-real-investors)
7. [Verifying the source](#7-verifying-the-source)
8. [Making each authority a multisig](#8-making-each-authority-a-multisig)
9. [What to keep safe](#9-what-to-keep-safe)
10. [Running it afterwards](#10-running-it-afterwards)
11. [Appendix: if it stops](#appendix-if-it-stops)

## 1. Testnet and mainnet at a glance

The same contracts and the same deploy script serve both networks. What
differs:

| | Testnet | Mainnet |
|---|---|---|
| Accounts | The harness makes 15 keys and funds them from friendbot | The harness makes 2 keys, `deployer` and `governance`. Every role is an address of yours in `scripts/harness/mainnet.json` |
| Deposit asset | A test USDC the harness issues | An existing classic asset, named by its code and issuer |
| Who closes setup | The deploy, with the harness's governance key | Your owner account, during the hand-over |
| Confirmation | None | `--network mainnet` and `CONFIRM_MAINNET` |
| Dry run | Refused | `--dry-run`, before anything is sent |
| Hand-over | Refused: there is none | `npm run handover` |
| Demonstration wallets | `npm run seed` onboards the test holders | `npm run claims`; each wallet signs its own transaction |
| Records written | `deployed.testnet.json`, `[staging.contracts]`, `deployments/staging.json`, the README addresses | `deployed.mainnet.json`, `[production.contracts]`, `deployments/production.json` |
| Keep-alive default | 30 days | 120 days |
| Commands that run | All of them | Only `deploy`, `handover`, `claims`, `multisig` and `extend` |

A testnet deployment keeps every authority's key in one file on your machine.
It is for trying the kit, never for holding value.

## 2. Before you start

### 2.1 Decide the values

**Decisions that can never change after the deploy.** The share token's name
and symbol are set in `scripts/harness/lib/network.ts`: every network's entry
takes `SHARE_TOKEN`, which is `Strata Vault USDC` and `bvUSDC`. Give the
mainnet entry its own `shareToken`. The deposit asset and the claim issuer's
owner (`kyc-provider`) are set in `mainnet.json` (2.6). None of these can
change once the contracts exist
([Configuration Guide §3.4](./CONFIGURATION.md#34-what-never-changes)). The
dry run prints them in a block of what is fixed for good, and marks the name
and symbol when they equal the test networks' (4.1).

**The oracle and vault settings.** The mainnet entry in
`scripts/harness/lib/network.ts` ships with the test networks' values: a
one-hour freshness window, a 60-second cooldown, a 120-second notice and a
one-day minimum epoch duration. They suit a test run, not a fund. Decide each
one; do not leave them as they are. The dry run marks every setting that
equals the test network's value (4.1).

The [Configuration Guide](./CONFIGURATION.md) owns the reasoning. Each value
follows from how the fund works:

| Value | Rule | Bounds the contracts enforce |
|---|---|---|
| Freshness window (`freshness_duration`) | Longer than the longest gap the attester plans between two reports, weekends and holidays included, with slack for a late one. At least the notice. Deposits are refused while no report is valid | 1 second to 35 days |
| Cooldown (`cooldown_secs`) | No shorter than the time the guardian or governance needs to notice a bad report and pause the NAV: each cooldown lets one more capped move land | At least 1 second, at most the freshness window |
| Notice | The time after the cut-off to value the fund, raise the cash leavers are owed, and check the report before it prices anything. Follow the fund's redemption terms | At most 30 days, and at most the timelock delay: 7 days at launch |
| Minimum epoch duration | Longer than the longest normal epoch, holidays included, so an outsider seals only once the manager has really stopped | 1 to 30 days |

Sources: [§1.4](./CONFIGURATION.md#14-the-oracles-limits),
[§2.2](./CONFIGURATION.md#22-notice) and
[§2.3](./CONFIGURATION.md#23-minimum-epoch-duration) of the guide, and the
kit spec's
[parameter table](./kit-spec.md#deploy-time-parameters-constructor_args).

**The launch price and the band.** The first report sets the first price:
the fund's NAV per share at launch, for example 1.00 if a share starts at one
unit of the deposit asset. It has no earlier price, so the rise and fall caps
do not apply to it; only the band does (`min_answer` to `max_answer`). Set the
band around the launch price. The guide's example below assumes a launch at
1.00 and sets the band from a tenth to ten times that.

**An example, not a recommendation:** a fund priced once per business day,
launching at 1.00. The manager seals at 16:00 UTC; the administrator reports
by 18:00 UTC. From the guide's
[worked example](./CONFIGURATION.md#41-a-fund-priced-every-business-day):

| Value | Setting | Why |
|---|---|---|
| Notice | 4 hours (`14400`) | The report lands about two hours after the cut-off; the two hours left let the guardian pause the NAV if it is wrong |
| Minimum epoch duration | 5 days (`432000`) | Longer than the longest normal epoch: Friday to Tuesday after a holiday Monday |
| Freshness window | 5 days (`432000`) | Friday's report keeps deposits open until Tuesday's, with a day's slack |
| Cooldown | 12 hours (`43200`) | One report a day fits. With the 1% rise cap below, a stolen attester key lifts the price by at most about 2% a day |
| `max_up_bps` | `100` (1%) | Far above a normal day's move, and low enough to stop a mistyped rise |
| `max_down_bps` | `10000` | A real loss lands in one report |
| `min_answer` | 0.10 (`10000000000000`) | A tenth of the launch price |
| `max_answer` | 10.00 (`1000000000000000`) | Ten times the launch price |

**An attester that is a multisig.** Each report then needs enough of the
attester's signers to reach its threshold. Plan the freshness window around
the time it takes to gather them. If a report lands late, deposits stay closed
until it does.

**Where to set them.** The mainnet entry of `lib/network.ts` sets them. The
freshness window and the cooldown are on its own lines. The caps and the band
come from `band`, which the other networks share: give the mainnet entry its
own. The vault's settings come from `vaultConfigFor`, which sets the notice to
twice the cooldown and the minimum epoch duration to one day. Replace them
with your values. `lib/claims.ts` holds the one claim topic. Commit all of it
before the dry run: the hand-over compares the chain with these same values
(4.5).

The deploy sets no deposit cap and leaves the wind-down delay at 7 days, its
minimum. Set them after the hand-over (4.6).

### 2.2 The commit, the tools and the build

**Which commit.** Deploy a commit of your own repository that CI has built
green. The workflow `.github/workflows/build.yml` builds pushes only to
`main`, `feedback` or `tranche-3`, and pull requests; it never builds a tag
push. So deploy a commit pushed to one of those branches, and tag it as well
if you like, or add your own branch to the workflow's push branches in your
copy. A commit that lives only on a tag or on another branch gets no CI
hashes.

**Tools.** Install and build as the quickstart's steps 2 to 5 describe: the
pinned Rust toolchain, `stellar` 27.0.0, Node.js 22, `npm ci`,
`stellar contract build` and `npm run build:clients`
([Quickstart step 2](./INTEGRATION_QUICKSTART.md#step-2-install-the-rust-toolchain-and-the-stellar-cli)).

**Build where CI builds, and compare.** The workflow's `contracts` job prints
the SHA-256 of each Wasm, built on Linux x86_64 (`ubuntu-26.04`), on every run.
Its `wasm-hashes` job builds in the pinned container and fails if the hashes
differ from CI's build; it runs on every push, and is skipped on a pull request
that changes only documents. A pull-request run builds the pull request merged
into its base, which may not be your commit, so use the run for the push. If
your repository is a fork, turn GitHub Actions on in its settings first. Build
and install the container Wasm before deploying to mainnet:

```sh
gh run list --commit <commit> --workflow build.yml --event push
gh run view <run id>
gh run view --job <wasm-hashes job id> --log > ci-hashes.log
npm run build:reproducible -- --compare ci-hashes.log --install
```

This checks every Wasm hash against CI's build and records the comparison in
`target/wasm32v1-none/release/reproducible-build.json` (documented in full in
[the harness README](../scripts/harness/README.md#checking-a-deployment-against-the-source)).
GitHub keeps workflow logs for a limited time: keep a copy of CI's hashes with
the deployment record.

What the deploy enforces, or relies on:

- **It does not build.** It hashes the Wasm files in
  `target/wasm32v1-none/release/` and records those hashes with the
  checked-out commit. A mainnet deploy refuses Wasm that is not a container
  build of that commit compared with a reference via `--install`, and every
  deploy stops if an uploaded Wasm hash differs from what it checked. On
  testnet, run `stellar contract build` right before you deploy, at the commit
  you deploy (or install a compared container build).
- **It refuses uncommitted changes** to tracked files on testnet and mainnet,
  because the commit it records could not rebuild what it ships. Untracked and
  ignored files, such as your key files, do not count.
- **`HARNESS_NETWORK` and `--network` must agree.** When both are given and
  name different networks, the command refuses and names both.

### 2.3 Accounts on testnet

The deploy makes fifteen accounts and keeps their secret keys in
`.env.keys.testnet` at the root of your clone: `deployer`, `governance`,
`manager`, `treasury`, `guardian`, `compliance`, `compliance-backup`,
`attester`, `custodian`, `issuer`, `kyc-provider`, `holder-1`, `holder-2`,
`holder-3` and `outsider`. It funds each new one from friendbot. `issuer`
issues the test USDC that serves as the deposit asset. You fund nothing. To
use a key you already hold for one of these accounts, add its line before the
first deploy, as the
[harness README](../scripts/harness/README.md#account-keys) shows.

### 2.4 Accounts on mainnet

The harness makes two keys. Every other account is yours. Every address must
be a classic account (`G...`); the configuration check refuses anything else.

| Account | Made by | What it does | What it must hold, and why |
|---|---|---|---|
| `deployer` | The harness, in `.env.keys.mainnet` | Uploads the code, creates the contracts, creates `governance` | 350 XLM before the deploy, set in code. What is left is merged into `leftoverTo` when the deploy ends |
| `governance` | The harness, in `.env.keys.mainnet` | The setup key: signs the setup calls and the seven offers | 5 XLM, which the deploy sends it from the deployer: its minimum balance and its fees. Merged into `leftoverTo` when the hand-over ends |
| `owner` | You | Takes the seven contracts over and becomes governance | 1 XLM of minimum balance, 0.5 more per extra signer once it is a multisig, and the fees of fourteen hand-over transactions (each refused above 1 XLM) and of later governance calls |
| `leftoverTo` | You | Receives what is left in the two setup accounts | An existing account before the deploy |
| `manager`, `treasury`, `guardian`, `compliance`, `compliance-backup`, `attester` | You | Their roles | 1 XLM of minimum balance and the fee of each call they sign. Fees are small; the attester's recur, one per report |
| `custodian` | You | Receives the capital the treasury sends | 1 XLM of minimum balance and 0.5 more for a trustline to the deposit asset. Without the trustline, the transfer to it fails |
| `kyc-provider` | You | Owns the claim issuer for good; allows the keys that sign claims | 1 XLM of minimum balance and the fee of each `allow_key` (refused above 1 XLM) |
| Demonstration wallets | Their holders | Try the investor flows | 1 XLM of minimum balance, 0.5 for the trustline added later, and the `onboard` fee |

The deploy only names these addresses, so only `leftoverTo` must exist at the
deploy. `owner` must exist before the hand-over, and `kyc-provider` before the
claims command. Each one must exist and hold XLM before it first signs. The
contracts store only the addresses: adding signers to an account later changes
nothing on chain (section 8).

### 2.5 A role layout for three wallets

One layout the contracts and the deploy accept, for a small team or a
demonstration, with what each wallet's loss or theft would cost:

| Wallet | Holds | Kept | If it is lost | If it is stolen |
|---|---|---|---|---|
| 1 | `owner` (governance), `compliance-backup`, `kyc-provider` | Cold | Governance: no unpause, no setting, no upgrade, no hand-over. The backup's power to lift freezes. The claim issuer's owner: no new claim key and no removal, for good | Governance's powers: those that act at once now, the rest after the timelock delay. Freezing holders alone. Allowing a claim key of its own, and so letting any wallet onboard. Removing the kit's claim keys with `remove_key`: every onboarded holder's claim stops verifying, their deposit requests are refused, and their priced deposits not yet claimed are paid in cash (9.2) |
| 2 | `guardian`, `compliance` | Ready to act | Fast pauses. Listing, delisting and vetoes, until a timelocked change of the registry's compliance authority lands. Wallet 1 can still lift freezes | Pausing the vault and the NAV. Freezing, delisting and vetoing wallets |
| 3 | `manager`, `treasury`, `attester`, `custodian` | Day to day | Reports: deposits close when the last one expires, and a new attester waits for the timelock. Seals, until the minimum epoch duration has run. Transfers to the custodian, and the cash already sent there | Prices inside the band and caps, one capped move per cooldown. The moment of each seal. The vault's free reserve: the treasury sends it to the custodian, which is this same wallet |

It passes every check in 2.6, and a legal transfer, which needs compliance and
governance as two different accounts, uses wallets 2 and 1. `leftoverTo` can
be wallet 1.

What it trades away
([Configuration Guide §1.3](./CONFIGURATION.md#13-the-five-authorities)):

- Wallet 3 holds the treasury, the attester and the custodian. One stolen key
  there takes the free reserve and sets the price that values what is left. A
  fund keeps the custodian and the attester apart from the treasury.
- Wallet 1 holds governance and a `compliance` role, so governance can freeze
  holders by itself. The backup in wallet 1 cannot co-sign a legal transfer
  with governance: the share token refuses one account signing as both.

### 2.6 The configuration file

`scripts/harness/mainnet.json` holds public values only:

```json
{
	"depositAsset": { "code": "", "issuer": "" },
	"owner": "",
	"leftoverTo": "",
	"wallets": [],
	"roles": {
		"manager": "",
		"treasury": "",
		"guardian": "",
		"compliance": "",
		"compliance-backup": "",
		"attester": "",
		"custodian": "",
		"kyc-provider": ""
	}
}
```

Fill it in and commit it. A mainnet deploy, its dry run included, refuses
uncommitted changes.

**The pairs that are refused.** The vault's constructor refuses four pairs of
equal addresses (`RolesNotDistinct`): treasury and guardian, treasury and
governance, compliance and governance, compliance and treasury. The harness
checks the same pairs against `owner`, who becomes governance at the
hand-over, because the vault does not check them again then. Before anything
is sent, it refuses:

- `roles.treasury` equal to `roles.guardian`;
- `roles.compliance` equal to `roles.treasury`;
- `owner` equal to `roles.treasury` or `roles.compliance`;
- `roles.compliance-backup` equal to `roles.compliance`: the share token needs
  a second `compliance` holder;
- `owner`, `leftoverTo` or any role equal to one of the two setup keys;
- an address that is not a classic account.

Every other pairing is allowed. 2.5 shows what some of them cost.

**The deposit asset.** Name it by `code` and `issuer`. Anyone can create an
account and issue an asset with the same code, and look-alike issuers of
well-known codes exist on mainnet. Take the issuer from the issuer's own
`stellar.toml`:

1. Find the issuer's home domain on its official website.
2. Open `https://<home domain>/.well-known/stellar.toml`.
3. Under `[[CURRENCIES]]`, find the entry whose `code` is your asset, and copy
   its `issuer`.
4. Compare it with what you wrote, character by character.

The deploy derives the asset's contract ID from the code and the issuer. It
refuses to start unless a contract is at that ID, names itself
`<code>:<issuer>`, and has 7 decimals, the share token's. If no contract is
there, anyone can deploy the asset's contract:

```sh
stellar contract asset deploy --asset <code>:<issuer> \
  --source-account <your identity> --rpc-url "$RPC" --network-passphrase "$PASS"
```

**The issuer's flags.** No flag stops the deploy; whether to accept the
issuer's powers is your decision. The dry run and the deploy print one line
per flag, with what it lets the issuer do to the vault's balance, and record
the flags in the deployment record and the manifest (`asset.issuerFlags`):

| Flag | When it is set | What to decide |
|---|---|---|
| authorization required | The vault's contract cannot receive the asset until the issuer authorizes it, and neither can an investor's trustline | Arrange with the issuer that it authorizes the vault and each investor, or deposits fail |
| revocable | The issuer can freeze the vault's balance. Every payment into or out of the vault, new deposits included, then fails inside the asset until the freeze lifts | Whether you accept that the issuer can stop every exit for as long as it likes |
| clawback enabled | The issuer can take asset out of the vault's balance. The vault then pays cancellable escrow first, then priced claims, and refuses the rest by name until the treasury funds the gap | Whether you accept that the issuer can take the vault's cash; the loss reaches holders through the NAV |
| immutable | The issuer can never change these flags | When it is not set, the issuer can change them later. Clawback turned on later reaches only balances opened after that |

Choose an issuer whose powers you can explain to investors, and tell them
([Configuration Guide §1.1](./CONFIGURATION.md#11-the-deposit-asset),
[threat model X10](./THREAT_MODEL.md#x10-the-deposit-assets-issuer-freezes-or-claws-back-the-vaults-cash)).
While `immutable` is not set the flags can change, so read them again from
time to time. In the output of the command below, `flags` is the sum of 1
(authorization required), 2 (revocable), 4 (immutable) and 8 (clawback
enabled):

```sh
stellar ledger entry fetch account --account <issuer> \
  --rpc-url "$RPC" --network-passphrase "$PASS" --output json-formatted
```

**`leftoverTo`** receives the XLM left in the deployer when the deploy ends,
and in the governance account when the hand-over ends. It must already exist.
**`owner`** takes the seven contracts over (4.5). **`wallets`** lists the
demonstration wallets for `npm run claims` (4.7); none may be a setup key,
`owner` or a role address.

### 2.7 What it costs

Every figure here comes from one estimate made on 2026-11-30, at that day's
network settings. Fees and rent move with the network: estimate again before a
real deploy ([Configuration Guide §5](./CONFIGURATION.md#5-what-it-costs)).

| Item | About | Paid by |
|---|---|---|
| The deploy of the whole set | 330 XLM, of which all the setup calls together come to about 0.5. Most of it is rent for the entries' first lifetime, 120 days on mainnet | The deployer; the setup calls come out of the governance account's 5 XLM |
| What the deployer must hold first | 350 XLM, set in code. What is left goes to `leftoverTo` | Whoever funds the deploy |
| The hand-over | Its fees are not measured. The command refuses an owner transaction above 1 XLM; the seven offers come out of the governance account's 5 XLM | The owner; the setup key |
| Onboarding one demonstration wallet | 0.17 XLM. The command refuses one above 2 XLM | The wallet's holder |
| Rent on all of the set's code and data | 2.75 XLM a day, about 1,000 XLM a year | A keep-alive run pays rent for the days it adds to the entries it extends: about 30 days' worth on a 30-day schedule. Each caller pays for the entries its call renews |
| The first year | About 1,004 XLM, derived from the figures above: 330 for the deploy, which covers the first 120 days, plus 245 days of rent at 2.75 a day (about 674) | |

Minimum balances are not fees. Each account keeps its own (2.4), and merging
an account sends all of its XLM, minimum balance included, to the destination.
A new deploy after a failed one costs the deploy again.

## 3. Deploy to testnet

```sh
HARNESS_NETWORK=testnet npm run deploy -w scripts/harness
```

The deploy makes or reuses the fifteen keys and funds new accounts from
friendbot. It creates the test USDC and takes back any the accounts hold. It
uploads the code, creates the nine contracts, wires them, closes every setup
with the harness's governance key, and checks the vault.
[Quickstart step 6](./INTEGRATION_QUICKSTART.md#step-6-deploy-your-vault-to-testnet)
shows a full run.

**You should see,** at the end: `health {...}` with `setup_open` false,
`feed_valid` false and every other field true; `sep40_feed follows the
vault`; `wrote deployed.testnet.json`; and a line asking you to commit
`environments.toml`, `deployments/staging.json` and the README addresses.

**Check before you go on.** The deploy stops by itself if the vault's wiring
is wrong. Commit the three files: the app builds against `[staging.contracts]`,
its client generation checks each contract's code against
`deployments/staging.json`, and a later testnet deploy refuses to start while
they are uncommitted.

**What it writes:** `.env.keys.testnet` (the fifteen secret keys; git ignores
it; back it up); `scripts/harness/deployed.testnet.json` (the contract IDs,
the commit, the ledger the deploy started at, each Wasm's SHA-256 and size,
and the public keys; the previous record is kept as
`deployed.testnet.<timestamp>.json`); `[staging.contracts]`,
`deployments/staging.json` (the manifest, section 7) and the README's
addresses table.

If it stops, see [A.1](#a1-the-testnet-deploy).

**The first report and test investors.** Post the first report with
`HARNESS_NETWORK=testnet npm run test:sep40 -w scripts/harness`. When the feed
has no valid price, it has the `attester` key report one first: the last price
again, or 1.00 when there is none
([Quickstart step 7](./INTEGRATION_QUICKSTART.md#step-7-deploy-your-consumer-and-read-the-price)).
`npm run seed` and the scenarios onboard the test holders; the
[harness README](../scripts/harness/README.md#running-one-scenario) gives
their order. Testnet has no hand-over: both the hand-over and the claims
command refuse it.

## 4. Deploy to mainnet

The [mainnet path](#the-mainnet-path) gives the order. This section takes each
step in turn.

### 4.1 The dry run

```sh
npm run deploy -w scripts/harness -- --network mainnet --dry-run
```

It needs no confirmation and sends nothing. The first time, it creates
`.env.keys.mainnet` with the two setup keys. Git ignores the file, and only
your user can read it. The dry run reads the deployer's balance, the asset's
contract, the issuer's flags, whether `leftoverTo` exists and whether the
guardian, treasury, attester, compliance and compliance-backup accounts are
multisigs that pass
the policy (section 8). Until they are, it ends `not ready:` and lists them;
set them up next (step 5), then run it again.

**You should see,** on the first run, something like this (the flags are an
example, and some lines are shortened):

```text
describing a deploy to mainnet (https://soroban-rpc.mainnet.stellar.gateway.fm)
setup keys in .env.keys.mainnet (2 new)
dry run of a deploy to mainnet: nothing is signed or sent
deployer     <deployer> holds 0.0000000 XLM; the deploy needs 350.0000000 XLM, 350.0000000 XLM short
governance   <governance> is created from the deployer with 5 XLM and signs the setup
fixed for good once the deploy runs; neither the setup key nor the owner can change these later:
  share token name Strata Vault USDC (the test network's value)
  share token symbol bvUSDC (the test network's value)
  deposit asset USDC issued by <issuer>, its contract on mainnet <asset contract>, 7 decimals
  claim issuer owner (roles.kyc-provider) <kyc-provider>
  the bindings the deploy makes: the vault's asset, share token and oracle; ...
the deposit asset's issuer <issuer>; the kit removes none of these risks:
  authorization required: not set. ...
  revocable: set. The issuer can freeze the vault's balance: ...
  clawback enabled: not set. ...
  immutable: not set. ...
roles, from scripts/harness/mainnet.json (kyc-provider owns the claim issuer for good):
  manager            <manager>
  ...
  kyc-provider       <kyc-provider>
the deployer's leftover XLM is merged into <leftoverTo>
  oracle freshness_duration 3600 (the test network's value)
  oracle cooldown_secs 60 (the test network's value)
  ...
  vault min_epoch_duration_secs 86400 (the test network's value)
10 of 10 share token names and oracle and vault settings are the test network's values: check each before a real deploy
owner        <owner> takes the seven contracts over after the deploy (npm run handover)
the deploy leaves every setup open and allows no claim key: both wait for the owner's wallet
not ready:
  the deployer <deployer> holds 0.0000000 XLM, and a mainnet deploy needs 350.0000000 XLM: pay it 350.0000000 XLM more
```

How to read each line:

| Line | What it tells you | Check |
|---|---|---|
| `setup keys in .env.keys.mainnet (N new)` | How many setup keys it just made | 2 the first time, 0 after. New keys on a later run mean the file was lost |
| `deployer ... holds ...` | The deployer's balance and what the deploy needs | Pay what it says is short (4.2) |
| `governance ...` | The setup key, created with 5 XLM | It controls the set until the hand-over |
| `fixed for good ...` and five lines | What no one can change after the deploy: the share token's name and symbol, marked when they equal the test networks'; the deposit asset with its contract ID and decimals; the claim issuer's owner; the bindings between the contracts | Each is what you decided (2.1). The asset's issuer matches its `stellar.toml` (2.6) |
| `the deposit asset's issuer ...` and four lines | Each flag, set or not, and what it lets the issuer do | Decide as 2.6 says |
| `roles, from ...` and eight lines | Each role address, read from the file | Each is the account you mean. `not set` means empty |
| `the deployer's leftover XLM is merged into ...` | Where the deployer's XLM goes | It must not end `which has no account on mainnet` |
| `oracle ...`, `vault ...` and the count line | Each setting, in seconds, basis points and 14-decimal prices, marked when it equals the test network's value. The count includes the name and symbol | Each is the value you decided (2.1) |
| `owner ...` | The account that takes the contracts over | It is yours and it exists |
| `ready: the deploy would start now`, or `not ready:` and a list | Whether a real deploy would start, counting the deployer's balance. Exits 0 when ready, and non-zero after printing the whole report when not ready | Fix everything listed: [A.2](#a2-the-dry-runs-messages) |

The dry run exits 0 only when it ends `ready: the deploy would start now`.
When anything is listed under `not ready:`, it exits non-zero after printing
the whole report. It stops with an error, before it prints the configuration,
when the Wasm is not built, when `deployed.mainnet.incomplete.json` exists,
when the checkout has uncommitted changes, or when the network is not mainnet.
Commit each fix, then run the dry run again.

#### Back up the setup key file now

Do this before any XLM goes to the deployer. From the deploy until the end of
the hand-over, `.env.keys.mainnet` controls the whole set, and nothing can
recover it if it is lost.

- Copy it to offline storage, for example an encrypted USB drive. Check the
  copy byte for byte (`cmp .env.keys.mainnet <copy>`).
- Give the copy to a second person you trust, who keeps it apart from the
  operator's machine. Write down the two public keys the dry run printed, next
  to the copy.
- As soon as the deploy writes `scripts/harness/deployed.mainnet.json`, back
  it up the same way. Git ignores it, the hand-over and the claims command
  refuse to start without it, and no command rebuilds it.
- When the hand-over deletes the key file (4.5), destroy every copy of it too.

### 4.2 Pay the deployer

Send the deployer what the dry run shows as short, from any wallet. If the
deployer has no account yet, the first payment must create it. Many wallets do
that by themselves. With the Stellar CLI, the starting balance is in stroops:

```sh
stellar tx new create-account --source-account <your funding identity> \
  --destination <deployer> --starting-balance 3500000000 \
  --rpc-url "$RPC" --network-passphrase "$PASS"
```

The 350 XLM is set in `lib/network.ts`. If your own estimate is higher (2.7),
pay more: the deploy only checks that the deployer holds at least 350 XLM. Run
the dry run again. It should end `ready: the deploy would start now` and exit 0.

### 4.3 The deploy

**The confirmation value.** Four mainnet commands send transactions: the
deploy, the hand-over, the claims command and `multisig apply --send` (which
asks only when an account has a change to send). Each needs `--network mainnet`
on its command line, and `CONFIRM_MAINNET` set to the first eight characters
of the commit checked out when it runs. It checks both before it reads a key.
Dry runs skip the check. Read the value with `git rev-parse --short=8 HEAD`
each time: once you commit the deploy's records, it is no longer the deploy's
commit. The deploy refuses uncommitted changes; the hand-over, the claims command and
`multisig` do not. After `multisig` writes a created address into
`mainnet.json`, commit the file before the deploy.

```sh
git rev-parse --short=8 HEAD
CONFIRM_MAINNET=<eight characters> npm run deploy -w scripts/harness -- --network mainnet
```

**What it checks first.** It refuses to start if the configuration has a
problem, the asset does not match, the issuer's account cannot be read,
`leftoverTo` does not exist, guardian, treasury, attester, compliance or compliance-backup is not
a multisig that passes the policy (governance is not checked: it becomes one
after the hand-over), or the deployer holds less than 350 XLM. Nothing
is sent before these pass. It then prints what is fixed for good, the
issuer's flags and the oracle and vault settings, as the dry run does.

**What it sends, in order:**

1. The deployer creates the governance account with 5 XLM.
2. The deployer uploads the code and creates the nine contracts: compliance,
   claim topics, identity registry, identity verifier, claim issuer (owned by
   `kyc-provider`), share token, oracle, vault and SEP-40 feed.
3. The governance key sends fifteen setup calls. On the share token it grants
   the vault the `manager` role and `compliance-backup` the `compliance` role,
   and binds the token to the vault. It requires KYC (topic 1) and trusts the
   claim issuer for it. It binds the registry to the verifier, and the claim
   topics, the registry, the verifier, the compliance contract and the oracle
   to the vault. It binds the share token to the compliance contract. It sets
   the vault's custodian, notice and minimum epoch duration.
4. It reads back the feed: it must name the vault and quote its asset and
   share token.
5. It writes the records, then merges the deployer into `leftoverTo`.

It closes no setup and allows no claim signing key.

**You should see,** among the lines: each contract's ID, `commit <hash>`,
`every setup left open: the owner's wallet takes governance over, then closes
them`, `sep40_feed follows the vault`, `wrote deployed.mainnet.json`, a line
asking you to commit `environments.toml` and `deployments/production.json`,
and last `merged the deployer's leftover into <leftoverTo>`.

**What it writes:** `scripts/harness/deployed.mainnet.json` (the contract
IDs, the commit, the ledger the deploy started at, each Wasm's SHA-256 and
size, the issuer's flags and the public keys; git ignores it; back it up, as
the hand-over and the claims command read it), and `[production.contracts]`
in `environments.toml` with `deployments/production.json`, the manifest
(section 7). Commit those two before the hand-over.

**The state it leaves.** The governance setup key is admin of seven contracts:
the vault, the oracle, the share token, the compliance contract, the identity
registry, the identity verifier and the claim topics. Every setup is still
open, so an admin's changes take effect at once, with no timelock. The vault
takes no deposit while its setup is open (`SetupOpen`). The oracle holds no
report. The claim issuer allows no key. The deployer account is gone.

**Check before you go on.** On mainnet the deploy does not call `health()`:
setup is still open. Run the hand-over's dry run (4.5) now. It should list
seven offers and no `differs:` line.

If it stops, see [A.3](#a3-the-mainnet-deploy).

### 4.4 Rehearse the owner's signing

Before the mainnet deploy, have the owner's wallet sign one throwaway contract
call on testnet, through the path you will use on mainnet, and check that the
wallet shows the transaction hash. For example, with the wallet's account
funded from friendbot, a transfer of one stroop of XLM through the native
asset's contract:

```sh
NATIVE=$(stellar contract id asset --asset native --network testnet)
stellar contract invoke --network testnet \
  --source-account <wallet address> --sign-with-ledger \
  --id "$NATIVE" -- transfer --from <wallet address> --to <any other account> --amount 1
```

If you will sign in Stellar Lab, build the call there and sign it with the
same wallet. This shows that the wallet can sign a contract call as the
transaction's source, which is what the hand-over asks of it. If the device
refuses, look for a setting that lets it sign contract calls. If your owner
will be a multisig at the hand-over, rehearse a call signed by its quorum
instead, collected within 30 minutes (8.1).

### 4.5 The hand-over

The hand-over moves the seven contracts from the setup key to `owner` and
closes their setups. It sends 23 transactions: 7 offers, 7 accepts, 7 closes
and 2 merges. On a local network, with a test signer that signs at once, a
clean hand-over took about 52 seconds: about 31 for the offers and accepts,
about 20 for the closes and the merges. That is the tool's and the network's
share. The rest is a person signing fourteen transactions in a wallet, one at
a time, since the command builds each only after the previous one has landed;
mainnet's ledgers and RPC will also differ. Book a session with the operator
and the owner together.

**Time limit.** Run it within about seven days of the deploy. No view lists
the identity verifier's protocol addresses, so the hand-over rebuilds that
list from the verifier's events since the deploy's first ledger. It does so in
the dry run, before the first close and at the end. An RPC keeps events for a
limited time: seven days by default on Stellar's RPC. After that, point
`HARNESS_RPC_URL` at an RPC that still holds the deploy's ledgers. If the
events cannot be read to the end, the command stops.

**Before you start.** Commit what the deploy wrote: `environments.toml` and
`deployments/production.json`. Change nothing on the set and post no report:
the command compares the chain with your configuration and stops on any
difference.

**Dry run:**

```sh
npm run handover -w scripts/harness -- --network mainnet --dry-run
```

It needs no confirmation and reads no key. It checks that the RPC serves
mainnet and that `owner` exists, prints the next steps from what the chain
shows now, and prints one `differs:` line per difference from the
configuration and the record.

**Run it,** with the confirmation value of the commit checked out now (4.3):

```sh
git rev-parse --short=8 HEAD
CONFIRM_MAINNET=<eight characters> npm run handover -w scripts/harness -- --network mainnet
```

The command checks that the setup keys are the ones the deployment was made
with. It never asks for the owner's key. You can stop it at any point and run
it again; it reads the chain and carries on from there. If an offer has run
out, it makes a new one. If the owner did not sign a transaction in time, it
builds a new one. It runs in five phases.

**Phase 1: the offers.** The command signs and sends seven
`transfer_admin_role` calls with the setup key, offering each contract to
`owner`. It prints `offered <contract> to the owner until ledger <n>`. Each
offer lasts 120,960 ledgers, about seven days, capped at the network's maximum
entry lifetime less one ledger. When an offer has less than 30 minutes left,
the command makes a new one before the owner accepts.

**Phase 2: seven acceptances.** The owner signs `accept_admin_transfer` on the
share token, the claim topics, the identity registry, the identity verifier,
the compliance contract, the oracle and the vault, one at a time. Each
transaction arrives as a block like this:

```text
The owner's wallet signs: accept share_token (valid for 30 minutes)
  decoded from the transaction: accept_admin_transfer() on share_token <contract ID>, from <owner>, fee at most <fee> XLM, valid until <time>
  hash: <hash>
  transaction (base64 XDR, unsigned): <XDR>
  sign and submit in Stellar Lab, with a wallet extension, a Ledger or a Trezor:
    https://lab.stellar.org/transaction/cli-sign?networkPassphrase=...&xdr=...
  or with a Ledger from the Stellar CLI:
    stellar tx sign --sign-with-ledger --network-passphrase "..." "<XDR>" | stellar tx send --rpc-url ... --network-passphrase "..."
Check that the hash your wallet shows is the one above.
Waiting for the network to show it...
```

Sign and submit it with one of the two paths. Before you sign, check that the
function is `accept_admin_transfer` or `finish_setup` with no arguments, that
the contract ID is the one `deployments/production.json` lists for that name,
that the source is `owner`, that the fee is what you expect (the command
refuses one above 1 XLM), and that the hash your wallet shows is the printed
hash. To check the transaction without the command:

```sh
stellar tx decode --output json-formatted "<XDR>"
stellar tx hash --network-passphrase "$PASS" "<XDR>"
```

Each transaction is valid for 30 minutes. The command checks the contract and
the printed hash every 5 seconds. If the printed transaction fails, it says so
at once, with the network's result code; run the command again for a fresh
one. The command watches the contract, not only the hash: if your wallet
rebuilt the transaction and it landed under another hash, the step still
counts, and the command says so. If nothing shows by one minute after the
transaction's validity ends, the command stops; running it again builds a new
one.

Send nothing else from the owner's account while a transaction waits. The
transaction carries the account's next sequence number, so any other
transaction from that account first makes it fail. If the owner is already a
multisig, each transaction needs signatures that reach the owner's medium
threshold, all collected within the 30 minutes (8.1).

**Phase 3: the comparison.** Nobody signs anything. Before the first close,
the command compares the chain with `mainnet.json`, the values in
`lib/network.ts` and the deployment record: every role holder on the vault,
the oracle and the share token (a setup key holding a role is a difference,
and so is the owner holding the vault's treasury role); the vault's custodian,
notice, minimum epoch duration, deposit cap (none) and wind-down delay (7
days); pauses; the oracle's settings, and that it holds no report and no
cleared report; a share supply of zero and no frozen named address; the
compliance contract's linked token and modules (none); the claim topics and
trusted issuers; the registry's verifier, compliance authority and identity
code; the verifier's protocol addresses (the vault only); every binding to the
vault, the feed's included; and no timelocked change waiting anywhere. While
setup was open, the setup key could have changed any of these at once.

If all match, it prints
`the chain matches the configuration and the deployment record`. Otherwise it
stops, lists the differences under each contract, and says for each contract
whether its setup is still open, so the owner can correct them at once, or
closed, so only through the timelock. Decide which side is right. If the file
is wrong, fix it and commit. If the chain is wrong, the owner, now admin, makes
the ordinary admin call while that contract's setup is open, for example
`revoke_role` for an extra role holder or `set_custodian`, then runs the
command again. A report or a cleared mark on the oracle cannot be corrected,
only accepted:
[A.5](#a5-a-report-or-a-cleared-mark-already-in-the-oracle). A refusal that
names an admin, an offer or a closed setup the command did not cause:
[A.4](#a4-the-hand-overs-refusals).

**Phase 4: seven closes.** The owner signs `finish_setup` on the same seven
contracts, in the same order, each as in phase 2. The vault comes last, only
once the other six are closed. Each close is for good: from then on that
contract's admin changes wait for the timelock.

**Phase 5: the end.** The command checks that no offer is pending and that the
vault's `health()` shows `setup_open` false and every wiring flag true (5.2).
It compares the chain again, then merges the governance account into
`leftoverTo`, and the deployer too if it still exists. You should see
`every contract is under the owner with setup closed, and the vault's health
is clean`, one `merged ...` line per account, and a line saying the key file
can be deleted. If a merge fails, run the command again; it retries only while
the second comparison passes, so a change made after the closes means merging
by hand (A.4). Once both setup accounts are gone, a later run needs no key
file: it says the hand-over is over only if all seven contracts are under the
owner with setup closed, and otherwise refuses (A.4).

**Delete the key file** once both setup accounts are gone; the command never
deletes it before:

```sh
CONFIRM_MAINNET=<eight characters> npm run handover -w scripts/harness -- --network mainnet --delete-keys
```

### 4.6 After the hand-over: the deposit cap and the wind-down delay

The owner, as governance, signs both. Set them before the first report: no
deposit can be made before then.

| Call | Argument | After setup |
|---|---|---|
| `set_deposit_cap` on the vault | `cap`: the most deposited capital, in base units of the asset (7 decimals: 1,000,000 USDC is `10000000000000`); none for no cap | Takes effect at once, raising, lowering or removing |
| `set_wind_down_delay` on the vault | `secs`: seconds, from 7 to 90 days | Raising takes effect at once. Lowering is refused (`UseTimelock`) and goes through `propose_change` instead |

The deploy leaves the wind-down delay at its minimum, so after the hand-over
you can only raise it, and that takes effect at once:

```sh
stellar contract invoke --id <async_vault> --source-account <owner> --sign-with-ledger \
  --rpc-url "$RPC" --network-passphrase "$PASS" -- set_deposit_cap --cap 10000000000000
stellar contract invoke --id <async_vault> --source-account <owner> --sign-with-ledger \
  --rpc-url "$RPC" --network-passphrase "$PASS" -- set_wind_down_delay --secs 1209600
```

These commands were checked only against `stellar` 27.0.0's help and the
contract's interface, and have not been run.

For a multisig owner, the admin console builds the call and gives a `/sign`
link that each signer opens
([threat model R12](./THREAT_MODEL.md#r12-a-crafted-transaction-on-the-consoles-signing-page)).
Read the values back with `deposit_cap` and `wind_down_delay`, as 5.2 reads
`health`.

### 4.7 Demonstration wallets

`npm run claims` onboards the wallets listed under `wallets` in
`mainnet.json`. Run it after the hand-over; the wallets cannot deposit before
then anyway. Its claims are demonstration claims: no KYC service stands behind
them.

```sh
npm run claims -w scripts/harness -- --network mainnet --dry-run
CONFIRM_MAINNET=<eight characters> npm run claims -w scripts/harness -- --network mainnet
```

The confirmation value follows 4.3. A listed wallet that is a setup key,
`owner` or a role address stops the whole run before anything is read.

**What it reads.** For each wallet: whether its account exists, its identity
contract, whether the verifier the share token uses accepts it, refuses it or
fails instead of answering, whether the share token has frozen it, when its
claim from the kit's issuer ends, and whether it has a trustline to the
deposit asset. It prints one line per wallet with what comes next. It builds
nothing for a wallet with no account, a frozen wallet, or one whose verifier
fails. The dry run also says which wallets need a new claim and which have a
kept claim whose key is allowed now. It signs, writes and sends nothing.

**What a run does:**

1. For each wallet with a kept claim, it asks the claim issuer whether that
   claim's key is allowed at this moment. Only then does it reuse the claim.
2. If any wallet needs a claim, it makes a signing key in memory, signs the
   claim of every such wallet with it, and drops the secret before it prints
   or writes anything. It keeps only public data in
   `scripts/harness/deployed.mainnet.claims.json`, which git ignores: every
   key's public part and each wallet's latest claim.
3. The claim issuer's owner, `kyc-provider`, signs one `allow_key` for that new
   key. The command prints it like a hand-over transaction, valid for 30
   minutes, and waits for it to land. This is the only `allow_key` a run ever
   builds: no run asks to allow an earlier key.
4. For each wallet, it prints an unsigned `onboard` transaction with the
   wallet as its source, or an `add_claim` when the wallet already has an
   identity whose claim lapsed or is refused. Each shows its fee and the end of
   its claim, and is valid for a week. The command refuses one whose fee is
   above 2 XLM, a ceiling set in code. It prints them all and exits.

Run it again to see who has signed. A later run rebuilds a pending transaction
from the kept claim, with no key and no new `allow_key`, as long as the claim
issuer allows that claim's key at the moment of the run. Otherwise it signs a
fresh claim with a new key and asks for that key's `allow_key`. To onboard
another wallet later, add it to `wallets`, commit, and run it again; that
takes a new key and one more `allow_key`.

**The order for each wallet's holder:**

1. Create the account and fund it: 1 XLM for the account's own minimum
   balance, 0.5 XLM more for the trustline it adds later, and the transaction
   fee. The identity is a contract, not an account, so it needs no reserve;
   its storage rent is part of the fee.
2. Once the operator has run the command, check the printed transaction as in
   4.5, then sign and send it before any other transaction from this wallet.
   Its sequence number was fixed when it was built, so another transaction
   first makes it fail with a bad sequence.
3. Then add the trustline to the deposit asset.

**When a claim lapses.** A claim is valid for 365 days, counted from one
minute before it is signed. When it lapses, the verifier refuses the wallet,
and the vault refuses its deposit requests. A deposit it requested earlier,
priced but not yet claimed, converts at claim: the holder is paid in cash at
the next epoch's price instead of shares, or, in a wind-down, the shares join
the wind-down payout. The holder can still cancel a deposit request and
request or claim redemptions
([design §8.6](./strata-product-and-architecture.md#what-the-vault-does-with-each-answer)).
To renew, run the command again: it signs a fresh claim with a new key, the
claim issuer's owner allows that key, and the holder signs `add_claim`.

**What a claim key could do.** The claim issuer accepts a claim from any key
its owner allowed, and `onboard` needs only the wallet's own signature. So
whoever held a key's secret could onboard any wallet, not only the listed
ones. That is why each key lives for one run, and its secret is never in a
file, an environment variable, a log or the terminal. Old keys stay allowed on
chain and are harmless, since their secret no longer exists. To remove one,
see 9.2.

If something stops, see [A.6](#a6-the-claims-command).

## 5. The first report and the live checks

### 5.1 The first report

The attester posts it with `attest` on the oracle. Deposits are refused until
a report is valid. On testnet, post it any time after the deploy (section 3).
On mainnet, post it only after the hand-over ends: a report posted before then
stops the hand-over until the owner accepts it by its values (A.5).

The call is `attest(input, caller)`. `caller` is the attester's address, which
signs. `input` is a record of four fields:

| Field | What it is | Example |
|---|---|---|
| `nav_per_share` | The price per share at 14 decimals: asset base units per share base unit. It must lie inside the band; later reports must also stay within the caps, one cooldown apart (2.1) | `100000000000000` is 1.00 |
| `expires_at` | When the report should stop being valid, in Unix seconds. The oracle keeps the earlier of this and the end of its freshness window, and refuses a time that ends inside the cooldown. The simplest safe rule: now plus the freshness window. "Now" comes from your clock: if it lags the ledger's, the stored expiry shrinks by the lag, and a report is refused when the cooldown is close to the freshness window, so keep the cooldown well below it (2.1) | `$(( $(date +%s) + 3600 ))` for a one-hour window |
| `proof_hash` | The SHA-256 of the valuation document behind the price, 32 bytes in hex, not all zeros. The oracle stores it and never checks it | The output of `shasum -a 256 <valuation document>` |
| `proof_uri` | Where the document can be read, at most 256 bytes. Empty when only the hash is published | `https://<your domain>/valuations/<date>.pdf` |

The attester can post it from the admin console
([README](../README.md#admin-panel)), built for mainnet with
`ADDRESSES_ENV=production` as `app/.env.example` says, or with the Stellar
CLI:

```sh
stellar contract invoke --id <nav_oracle> --source-account <attester> --sign-with-ledger \
  --rpc-url "$RPC" --network-passphrase "$PASS" -- attest --caller <attester> \
  --input '{"nav_per_share":"100000000000000","expires_at":<unix seconds>,"proof_hash":"<64 hex characters>","proof_uri":"<URL>"}'
```

This command was checked only against `stellar` 27.0.0's help and the
contract's interface, and has not been run.

A report stays valid for at most the freshness window after it is accepted.
Deposits close again when it expires, so the attester must report at least
that often.

**When the SEP-40 feed first answers.** The feed returns the share price as
soon as the oracle holds a valid report, which can be before the vault's setup
closes: it never reads the vault's setup. It returns nothing while no report
is valid, while the NAV is paused, and once a wind-down is active. Tell
integrators so: a price on the feed does not mean the vault takes deposits.

### 5.2 The checks

Read the vault's `health()`. A read is only simulated, so it sends nothing and
signs nothing; the source can be any existing account:

```sh
stellar contract invoke --rpc-url "$RPC" --network-passphrase "$PASS" \
  --source-account <any existing account> --id <async_vault> -- health
```

On testnet, use `--network testnet` instead of the two RPC flags. The
deployment is live when `setup_open` is false and every other flag is true.
The [kit spec](./kit-spec.md#health-view) defines each flag. On mainnet the
hand-over checked every flag except `feed_valid`, `freshness_covers_notice`
and `min_epoch_duration_set` before it ended. If a flag is not as expected:

| Flags | If not as expected |
|---|---|
| `feed_valid` | **Wait.** False until the first report, when a report expires, and while the NAV is paused. Deposits are refused meanwhile; post a report (5.1) |
| `setup_open` | **Finish.** On mainnet the hand-over has not ended: run it again (4.5) |
| `decimals_match`, `addresses_distinct` | **Deploy again.** The asset and the share token are fixed when the vault is built, and the hand-over cannot end with these false |
| `freshness_covers_notice`, `min_epoch_duration_set` | **Correct.** Governance changes the freshness window, the notice or the minimum epoch duration; after setup, through the timelock |
| `token_bound`, `oracle_bound`, `compliance_bound`, `sole_token_manager`, `allowlisted`, `identity_ready`, `vault_unfrozen`, `compliance_governed`, `custodian_set`, `feed_answers` | **Correct.** They were true when the hand-over ended, so a change has landed since. Find it in the events (10.3), and correct it through governance, after setup through the timelock ([Configuration Guide §3.2](./CONFIGURATION.md#32-what-waits-for-the-timelock)) |

Then read the price through the feed, as
[Quickstart step 9](./INTEGRATION_QUICKSTART.md#step-9-read-the-price-yourself)
does, with your mainnet IDs. `npm run sep1` refuses mainnet: write the share
token's SEP-1 entry yourself, with the fields the README lists under
[Asset metadata (SEP-1)](../README.md#asset-metadata-sep-1).

## 6. Onboarding real investors

This runbook covers demonstration wallets only. Any real path must do what the
contracts require:

- the claim issuer's owner allows the KYC provider's signing key with
  `allow_key`, naming the claim topics contract and topic 1;
- the provider checks each investor off chain and signs a claim for the
  identity address the registry gives for that wallet (`identity_address`);
- each investor's wallet signs and pays for its own `onboard`;
- the compliance authority can delist and veto a wallet (`remove_identity`)
  and lift a veto (`lift_veto`).

Running that path, the KYC checks, the signing service and the provider's key,
is outside this kit's tooling. The design document describes it
([§8.6, Onboarding](./strata-product-and-architecture.md#onboarding)), and the
kit spec says how governance trusts another provider's issuer
([Replacing a Claim Issuer](./kit-spec.md#replacing-a-claim-issuer-or-the-registry)).

## 7. Verifying the source

Each deploy beyond the local network writes a manifest,
`deployments/staging.json` on testnet and `deployments/production.json` on
mainnet. It names one commit for the whole set, the ledger the deploy started
at, and for each contract its ID, the SHA-256 of its Wasm and the Wasm's size.
It also gives the investor identity code, which the registry deploys for each
investor, the asset's ID and, on mainnet, the issuer's flags as the deploy
read them. The deploy writes no manifest from a checkout with uncommitted
changes.

A third party checks a deployment in three steps:

1. **What the network runs.** For each contract in the manifest, fetch the
   code and hash it. The hash must equal `wasmSha256`:

   ```sh
   stellar contract fetch --id <contract ID> --rpc-url <rpc> \
     --network-passphrase "<passphrase>" --out-file fetched.wasm
   shasum -a 256 fetched.wasm
   ```

   On Linux, `sha256sum` does the same. The asset is a Stellar Asset Contract,
   which runs no Wasm, so only its ID is checked.

2. **What the commit builds.** Rebuild in the pinned container from any host with
   Git, Node.js and Docker (see the
   [harness README](../scripts/harness/README.md#checking-a-deployment-against-the-source)),
   or build directly on Linux x86_64 (`ubuntu-26.04`):

   ```sh
   git checkout <commit>
   npm run build:reproducible -- --compare deployments/production.json
   ```

   If rebuilding without the container, use `stellar` 27.0.0 and the toolchain
   in `rust-toolchain.toml` on Linux x86_64; a macOS native build gives
   different hashes for eight of the ten contracts.

3. **What CI built.** Compare with the hashes the `contracts` job printed for
   a push of that commit (2.2).

**What this proves:** the code at each contract ID is byte for byte the Wasm
that commit builds with that toolchain.

**What it does not prove:**

- that the code is correct or safe;
- that the commit is the one anyone reviewed;
- that the set is configured as intended: the roles, the settings and the
  wiring. The hand-over's comparison and `health()` check those;
- that the code stays: the vault, the share token, the oracle and the feed can
  be upgraded through the timelock. Check again after each applied change
  ([monitoring plan P7](./MONITORING_PLAN.md#p7-change-applied-cancelled-or-due));
- that the build tools are honest.

## 8. Making each authority a multisig

The kit deploys each authority as one key. `npm run multisig` sets each one
up as a native Stellar multisig account and checks it
([README](../scripts/harness/README.md#multisig)). The contracts see only
addresses. The quorum lives on the Stellar account: its signers, their weights
and its thresholds. Adding signers changes nothing in the contracts and waits
for no timelock. Set up and verify guardian, treasury, attester, compliance and
compliance-backup before the mainnet deploy: the deploy runs the same check on them and refuses
if any fails, and a dry run lists the failure as not ready. Governance is
converted after the hand-over (8.1). The `stellar` commands in 8.4 were run on
testnet with `stellar` 27.0.0: one signature gives `TxBadAuth`, two give
`SUCCESS`. Run the drill in 8.4 on testnet before you touch a mainnet authority.

### 8.1 Multisig and the hand-over: which first

**Recommended:** hand over to an owner account that still has one signer, the
wallet you rehearsed with (4.4). Then make the owner a multisig right after
the hand-over, before the first report.

Why:

- Each of the fourteen owner transactions must carry signatures that reach the
  owner's medium threshold within 30 minutes. With one signer, that is one
  person signing fourteen times. With several, all of them must gather
  fourteen times, each time inside the window.
- The owner's address does not change when signers are added, so the contracts
  see no difference and nothing waits for the timelock.
- No deposit can be made before the first report, so the single-signer
  window holds no investor money.

The cost: until the multisig step, one key controls governance. Keep the gap
short. If your owner must be a multisig from the start, rehearse a contract
call signed by its full quorum on testnet, collected within 30 minutes, before
the hand-over. The script can create that owner account before the deploy
(`"account": "create"`, see 8.3). Guardian, treasury, attester, compliance and compliance-backup
must be multisigs before the mainnet deploy: the deploy refuses otherwise. The
script refuses to change the owner while
a deploy setup account still exists, so a single-signer owner becomes a
multisig only after the hand-over is complete.

### 8.2 What to set

[Configuration, section 1.3](./CONFIGURATION.md#13-the-five-authorities) gives
the threshold policy of each authority, and `verify` checks it. In short:

- **Signers.** Add each person's own key as a signer, with a weight from 1 to
  255. Weight 1 each is the simplest.
- **Medium threshold.** The total signer weight each contract call needs. A
  contract checks a Stellar account's authorization against its medium
  threshold, and a contract call is a medium-threshold operation
  ([Stellar docs](https://developers.stellar.org/docs/learn/fundamentals/contract-development/authorization)).
  Payments are medium too.
- **High threshold.** Needed to change signers, weights or thresholds, and to
  merge the account
  ([list of operations](https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations)).
- **Low threshold.** Equal to the medium threshold. The high threshold is at
  least the medium one, for every authority: changing signers needs only high,
  so a lower value would let fewer keys than the quorum take the account over.
- **The master key** is the account's own key. Its weight starts at 1. The
  script sets it to 0 in the same transaction that sets the thresholds, and
  `verify` fails while it is above 0.

Each extra signer raises the account's minimum balance by one base reserve,
0.5 XLM. A dry run prints the XLM an account needs. One account holds at most
20 signers.

A threshold that no group of signers can reach locks the account. If it is
the medium threshold, the authority can never sign a contract call again. If it
is the high threshold, the account's signers can never change again. So the
signers left after you lose any one key must still reach the high threshold.
The script refuses a setup that fails this, or any other rule of the policy,
before it sends anything.

### 8.3 Set it up with the script

1. **Write the file.** Copy `scripts/harness/multisig.example.json` to
   `scripts/harness/multisig.json`. For each authority, give `account` as its
   address or `"create"`, the signers' public keys with weights, and the three
   thresholds. The keys are the authorities' names, with `"compliance-backup"`
   for the second compliance holder. The file holds public keys only. An existing `account` must be
   the address the roles file names for that authority (`mainnet.json` on
   mainnet, the `--config` file elsewhere), and no two authorities
   may name the same account.

2. **Dry run.** Nothing is sent without `--send`:

   ```sh
   npm run multisig -w scripts/harness -- apply --network mainnet
   ```

   It prints each account's signers and thresholds before and after, and the
   XLM each account needs. It refuses, naming the authority and the rule, a
   setup that breaks the policy. It also refuses an account with a signer the
   file does not name (it never removes a signer) and a change to the owner
   while a deploy setup account still exists.

3. **Send.** The master key signs, so its secret goes in the environment, one
   variable per authority (`MULTISIG_SECRET_GOVERNANCE`,
   `MULTISIG_SECRET_GUARDIAN`, `MULTISIG_SECRET_TREASURY`,
   `MULTISIG_SECRET_ATTESTER`, `MULTISIG_SECRET_COMPLIANCE`,
   `MULTISIG_SECRET_COMPLIANCE_BACKUP`), never in an
   argument or a file. Read it with `read -rs` so it stays out of the shell
   history. On mainnet, `CONFIRM_MAINNET` is the first eight characters of the
   checked-out commit, as for the hand-over:

   ```sh
   read -rs MULTISIG_SECRET_GOVERNANCE && export MULTISIG_SECRET_GOVERNANCE
   CONFIRM_MAINNET=<eight characters> \
     npm run multisig -w scripts/harness -- apply --network mainnet --send
   ```

   One transaction per account adds the signers, sets the thresholds and sets
   the master weight to 0. The network checks the signatures against the
   account as it was before the transaction, so the order inside it cannot lock
   the account. Afterwards the script runs `verify` on the accounts it changed
   and fails on any problem.

4. **An account that is already a multisig.** If its master key cannot reach
   the high threshold, the script refuses it and sends nothing. Change it
   with its signers, for example in Stellar Lab.

5. **Before a deploy: `"create"`.** `"account": "create"` makes a new account
   in one transaction: it funds the account, adds the signers, sets the
   thresholds and sets the master weight to 0. The funder's secret is
   `MULTISIG_FUNDER_SECRET`; on testnet, without it, friendbot funds the
   account and the new key signs the setup. On mainnet the funder is always
   required. The new key is random and is discarded. The script
   writes the new address into the roles file (`owner` for governance):
   `mainnet.json` on mainnet, the `--config` file elsewhere. Commit
   `mainnet.json` before the deploy, which refuses uncommitted changes. On mainnet it
   refuses once `deployed.mainnet.json` or `deployed.mainnet.incomplete.json` exists.
   Then replace `"create"` in `multisig.json` with the address it wrote before
   any rerun: a rerun with `"create"` funds a second account. If the send
   fails after it prints `creating <address>`, the transaction may still land:
   check that address on chain and, if it has the signers, put it in both files
   in place of `"create"`.

6. **Check at any time.** `verify` reads each authority's account from
   `mainnet.json` and writes nothing:

   ```sh
   npm run multisig -w scripts/harness -- verify --network mainnet
   ```

   It exits non-zero, naming the authority and the rule, when: a master weight
   is above 0; the signers left after losing any one key cannot reach the high
   threshold; high is below medium; an account misses its authority's policy; two authorities with
   different policies share an account; or a deploy setup key is a signer.

### 8.4 Rehearse it on testnet first

Make a testnet account with the same signers, weights and thresholds you plan
for mainnet. Check that the quorum works and that one signature fewer does
not. The drill sets up an existing, funded account, the same path as an
existing mainnet account. For a 2-of-3:

```sh
stellar keys generate drill --network testnet --fund
stellar keys generate signer-a --network testnet --fund
stellar keys generate signer-b --network testnet
stellar keys generate signer-c --network testnet

# A roles file of its own, and a multisig file that names the drill account
echo "{\"owner\": \"$(stellar keys address drill)\"}" > /tmp/drill-config.json
cat > /tmp/drill-multisig.json <<EOF
{ "governance": { "account": "$(stellar keys address drill)",
  "signers": [
    { "address": "$(stellar keys address signer-a)", "weight": 1 },
    { "address": "$(stellar keys address signer-b)", "weight": 1 },
    { "address": "$(stellar keys address signer-c)", "weight": 1 } ],
  "thresholds": { "low": 2, "medium": 2, "high": 2 } } }
EOF
MULTISIG_SECRET_GOVERNANCE="$(stellar keys show drill)" \
  npm run multisig -w scripts/harness -- apply --network testnet --send \
  --config /tmp/drill-config.json --file /tmp/drill-multisig.json

# A payment of one stroop is a medium-threshold operation, like a contract call
stellar tx new payment --network testnet --source-account "$(stellar keys address drill)" \
  --destination "$(stellar keys address signer-a)" --amount 1 --build-only > pay.xdr
stellar tx sign --network testnet --sign-with-key signer-a pay.xdr > pay-1.xdr
stellar tx send --network testnet pay-1.xdr     # one signature: refused
stellar tx sign --network testnet --sign-with-key signer-b pay-1.xdr > pay-2.xdr
stellar tx send --network testnet pay-2.xdr     # two signatures: accepted
```

A refused transaction is not applied and charges nothing, so the same
transaction can go again with more signatures. If `stellar tx send` reports it
too late, build it again and sign it sooner.

Then rehearse one privileged call of the kit with the quorum, on a testnet
vault, through the path you will use on mainnet. The admin console builds the
call and gives a `/sign` link that each signer opens to add a signature
([threat model R12](./THREAT_MODEL.md#r12-a-crafted-transaction-on-the-consoles-signing-page)).

`HARNESS_NETWORK=testnet npm run test:multisig -w scripts/harness` does the same on testnet with a
contract call: a 2-of-3 account passes `require_auth` with two signatures and
fails with one.

### 8.5 Which authorities matter most

1. **Governance** (the `owner` address after the hand-over). It administers
   seven contracts, upgrades code, grants roles, changes the custodian, and
   signs the feed's upgrades. Give it the highest threshold.
2. **The attester.** It sets the price inside the oracle's band and caps, and
   every price moves value between those who enter and those who leave.
3. **The treasury.** It sends free reserve to the custodian.
4. **Compliance.** It freezes holders and lists, delists and vetoes wallets;
   with governance, it moves a holder's shares on a legal order.
5. **The guardian.** It can only pause. Keep its threshold low, so it can act
   fast.

Outside the five: the KYC provider's account owns its claim issuer for good,
and the custodian holds the cash the treasury sends.

### 8.6 Meanwhile: what a single-key authority means

Until an authority is a multisig, one stolen key acts with all its powers, and
one lost key loses them
([threat model R4](./THREAT_MODEL.md#r4-an-authoritys-keys)). Section 9 says
what each loss costs. For governance, a thief can do at once what governance
does at once, and can queue code upgrades, role grants, a new custodian and a
hand-over, which land after the timelock delay. Holders see the queued changes
during the delay and can leave
([threat model R1](./THREAT_MODEL.md#r1-governance-compromised-the-changes-that-wait),
[R2](./THREAT_MODEL.md#r2-governance-compromised-the-powers-that-act-at-once)).

## 9. What to keep safe

### 9.1 The setup key file, until the hand-over ends

`.env.keys.mainnet` holds the deployer's and the governance account's secret
keys. The harness writes it readable only by your user, and git ignores it.
Back it up as 4.1 says.

- **If it leaks** before the hand-over ends, the holder controls all seven
  contracts at once: custodian, roles, issuers, protocol addresses, and offers
  of admin to anyone. Do not hand that set over; deploy a new one.
- **If it is lost** before the offers are made, the set cannot be handed over:
  deploy a new one. The hand-over command reads the file on every run except
  the dry run, and cannot run without it. Running the deploy again makes new
  keys for a new set; it does not recover the old ones.
- **Delete it** once both setup accounts are gone (4.5), and destroy every
  copy: from then on its keys control nothing, and no copy should outlive
  them.

`scripts/harness/deployed.mainnet.json` holds no secret, but the hand-over and
the claims command read it, and git ignores it. Back it up with the key file.

### 9.2 Claims and the claim issuer's owner

The claims command keeps no secret. Each claim key exists only in memory,
during the run that signs with it (4.7). The file it writes,
`scripts/harness/deployed.mainnet.claims.json`, holds public data only: the
keys' public parts and each wallet's latest claim. Back it up anyway. If it is
lost, the next run cannot reuse a kept claim: it signs fresh claims with a new
key, and `kyc-provider` signs one more `allow_key`.

What still matters is the `kyc-provider` account, which allows the keys (9.3).
If you think a claim key's secret was captured during a run, for example on a
compromised machine, `kyc-provider` removes that key on the claim issuer.
`remove_key` takes three arguments: the key's 32-byte public key in hex, the
claim topics contract, and the topic, 1. The kit allows each key under exactly
that contract and topic, so one call removes it. Get the hex from the key's
`G...` address, which the claims record keeps:

```sh
stellar strkey decode <claim key address>
stellar contract invoke --id <claim_issuer> --source-account <kyc-provider> --sign-with-ledger \
  --rpc-url "$RPC" --network-passphrase "$PASS" -- remove_key \
  --public_key <hex> --registry <claim_topics> --claim_topic 1
```

The `invoke` command was checked only against `stellar` 27.0.0's help and the
contract's interface, and has not been run.

From then on, every claim that key signed stops verifying, including those of
wallets already onboarded. Those wallets are refused until they hold a claim
from another allowed key: their deposit requests are refused, and a priced
deposit not yet claimed is paid in cash (4.7, "When a claim lapses"). Run the
claims command again to give them fresh claims.

### 9.3 Each authority's keys

| Authority | If its key is lost | If its key leaks |
|---|---|---|
| Governance | Nothing can unpause the vault, lift a NAV pause, change a setting, upgrade code, propose a wind-down or hand governance over: only governance can offer its own role. If the vault is paused when the key is lost, it stays paused: nothing is priced again; cancellations and claims already priced still pay | See 8.6 |
| Attester | No report: deposits stop once the last report expires, and later epochs cannot be priced. Governance revokes it at once and grants a new attester through the timelock ([kit spec](./kit-spec.md#when-the-manager-or-the-attester-stops)) | Reports inside the band and caps, one per cooldown. The guardian or governance pauses the NAV ([kit spec](./kit-spec.md#replacing-a-compromised-attester)) |
| Treasury | No capital goes to the custodian. Governance revokes it at once and grants a new one through the timelock | Free reserve goes to the custodian, and only there ([threat model R7](./THREAT_MODEL.md#r7-treasury-compromised)) |
| Compliance | See 9.4 | Freezes, delists and vetoes. Governance revokes its token role at once; its registry powers last until a timelocked change lands ([Configuration Guide §3.3](./CONFIGURATION.md#33-replacing-an-authority)) |
| Guardian | No fast pause. Governance can still pause the NAV and the share token, not the vault | Pauses; governance unpauses ([threat model R6](./THREAT_MODEL.md#r6-guardian-compromised)) |
| KYC provider | No new signing keys and no removals on its issuer, for good. Governance trusts a new issuer through the timelock | It allows a key of its own and signs claims for anyone, or removes the kit's keys (9.2) ([kit spec](./kit-spec.md#replacing-a-claim-issuer-or-the-registry)) |

### 9.4 The second `compliance` holder

The share token's `compliance` role lifts freezes, and a freeze holds what the
vault owes that holder until it is lifted. The share token refuses to let the
last holder of the role renounce it (`LastComplianceHolder`). Without a
holder, no freeze can be lifted until a new grant waits out the timelock: at
least seven days, and longer while the vault is paused. The deploy grants the
role to `compliance-backup` as well, and checks that the role has two holders.

Keep the backup's key cold, apart from the main compliance key. If the main
key is lost or revoked, the backup still lifts freezes. If both are lost,
frozen holders wait for the timelock. The backup covers only the share token's
role. The identity registry's compliance authority is the main `compliance`
address alone; if its key is lost, listing, delisting and lifting vetoes wait
for a timelocked change of that authority.

## 10. Running it afterwards

### 10.1 Who does what

The kit cannot name these people; you must:

- **Keep-alive:** one person, with a calendar reminder every 30 days (10.2).
- **Watching:** one person on call, who runs your watcher and is told of every
  alert (10.3).
- **Reporting:** the attester's schedule, which must beat the freshness window
  every time (5.1).

The keep-alive pays with the account in `STELLAR_ACCOUNT`. Give it a funded
account that holds no role, stored as a named identity in your system's secure
store, and name the identity rather than pasting a secret key:

```sh
stellar keys generate keepalive --secure-store
```

Fund its address, then use `STELLAR_ACCOUNT=keepalive`. A secret key typed
into an environment variable or a command line can end up in your shell's
history, where other programs running as you can read it.

### 10.2 Keep-alive

Every contract instance, its code and each pending timelock change is a ledger
entry with a lifetime. An entry nobody extends is archived. The extend command
restores each one that has archived, then extends each instance, the code it
runs, the code the registry deploys investor identities from, and each pending
change. It needs no authority: any funded account pays.

Always name the environment with `--env`:

```sh
# Mainnet
STELLAR_ACCOUNT=keepalive npm run extend -w scripts/harness -- --env production
# Testnet
STELLAR_ACCOUNT=keepalive npm run extend -w scripts/harness -- --env staging
```

Without `--env`, the command takes the environment from `ADDRESSES_ENV`, or
`staging` when that is unset. It refuses mainnet named only by
`ADDRESSES_ENV`. It takes the contracts and the RPC from `environments.toml`;
`HARNESS_RPC_URL` does not reach it.

It moves each entry's end of life to 120 days ahead on mainnet, and 30 days on
testnet and the local network. `--days <n>`, after the `--` and in digits
only, sets another length. Before it sends anything, it reads the maximum
entry lifetime the network reports and refuses an extension past it: at most
179 days while that maximum is 180 days, as it was on both public networks in
late 2026. It prints the network and the RPC first.

**How often: every 30 days.** On mainnet, with a 120-day reach, that leaves
about 90 days before anything archives, so even two missed runs leave a month
to spare. A run pays rent only for the days it adds (2.7,
[kit spec, Who pays](./kit-spec.md#5-storage-lifetime-ttl-policy)), so running
more often does not pay for more days. On testnet, run it at least every two
weeks: the reach is 30 days. Also run it before a long quiet period.

Skipped for about three months, entries fall under the contracts' 29-day
renewal threshold, and the next call that touches them pays to extend them; a
demonstration wallet's `onboard` can then go over the claims command's
ceiling (A.6).

**If entries archive anyway.** Archiving loses nothing (10.4). Until the next
keep-alive run, a call that needs an archived entry restores it in its own
transaction, and whoever sends that call pays, often an investor. The next
keep-alive run restores the rest and pays for it. A restored entry comes back
with the network's minimum lifetime, 120 days on mainnet, so each restore
there pays at least 120 days of rent.

The command extends nothing else. Balances, requests, roles and investors'
identity contracts are extended by the calls that use them, and restored by
the call that needs them.

### 10.3 What to watch

The kit ships no event collector. Nothing in it watches the chain or sends an
alert. An RPC keeps events for about a week: 120,960 ledgers by default, and
each provider sets its own. Events older than that are gone from the RPC. Run
your own watcher that stores each event as it reads it, or read from an
indexer that keeps full history.

The [monitoring plan](./MONITORING_PLAN.md) lists each signal, its threshold
and who acts. At launch, watch at least:

- [V1](./MONITORING_PLAN.md#v1-report-close-to-expiry) and
  [V2](./MONITORING_PLAN.md#v2-feed-not-valid): the report's expiry, since
  deposits close when it expires;
- [P5](./MONITORING_PLAN.md#p5-admin-hand-over) and
  [P6](./MONITORING_PLAN.md#p6-change-proposed-to-the-timelock): admin offers
  and changes proposed to the timelock;
- [P1](./MONITORING_PLAN.md#p1-vault-paused-or-unpaused) and
  [P2](./MONITORING_PLAN.md#p2-nav-paused-or-lifted): pauses;
- [T1](./MONITORING_PLAN.md#t1-instance-or-code-close-to-archiving): entries
  close to archiving.

### 10.4 Restoring archived data

Archiving loses nothing. An archived entry keeps its value, and a transaction
that includes the restore brings it back and pays for it. When a call needs an
archived entry, simulation adds the restore to the transaction; submit it as
simulated. A restored entry comes back with the network's minimum lifetime.
Only temporary entries are gone for good when they expire: a share-token
allowance and an offer of a contract's admin role.

The extend command restores instances, code and pending changes. If one call
needs too many restores for a single transaction, restore them first in
batches with `stellar contract restore` (`--id` for an instance, `--id` with
`--key-xdr` for a data entry, `--wasm-hash` for code), then simulate the call
again. This command was checked only against `stellar` 27.0.0's help. The kit
spec's [storage section](./kit-spec.md#5-storage-lifetime-ttl-policy) explains
what each contract extends.

### 10.5 Pausing and winding down

| Action | Who | Call | What investors can still do |
|---|---|---|---|
| Pause the vault | Guardian | `pause` on the vault | Claim, cancel and request a redemption. No deposit requests and no pricing; queued changes wait longer by the time paused |
| Unpause the vault | Governance | `unpause` on the vault | Everything |
| Pause the NAV | Guardian, or governance with `set_nav_paused(true)` | `pause_nav` on the oracle | Request a redemption, cancel requests, sealed epochs included, and claim what is priced. No reports, no pricing, no deposits |
| Lift the NAV pause | Governance | `set_nav_paused(false)` on the oracle | Everything, once a report is valid |
| Pause transfers between holders | Governance | `pause` on the share token | Every vault operation; only transfers between holders stop |
| Propose a wind-down | Governance | `propose_wind_down` on the vault | Everything except new deposits. Governance can cancel during the delay |
| Start the wind-down | Anyone, once the wind-down delay has run | `activate_wind_down` | Cancel and claim what is priced. It cannot be undone |
| Pay out a round | Anyone | `finalize_wind_down_round` | Holders collect their pro-rata share with `claim_wind_down` |

The guardian cannot unpause. The kit spec's
[invariants](./kit-spec.md#1-protocol-invariants--testable-properties),
Invariant 5 in particular, say which exits no pause can stop. The design
document's [§8.7](./strata-product-and-architecture.md#87-treasury-and-custodian)
describes the wind-down in full, including when it is finished. The
[monitoring plan](./MONITORING_PLAN.md#p9-wind-down) says what to watch while
it runs.

## Appendix: if it stops

### A.1 The testnet deploy

- **A friendbot or RPC error.** Run it again. It reuses the keys it wrote and
  does not fund an account twice.
- **It names `deployed.testnet.incomplete.json`.** An earlier deploy stopped
  after it had created contracts. A deploy cannot resume: move that file aside
  and deploy again for a new set. The contracts it lists stay on testnet,
  unused.
- **Uncommitted changes.** Commit or stash them, rebuild the contracts, and
  deploy again.
- **`no wasm for ...`.** Run `stellar contract build`.

### A.2 The dry run's messages

It stops with an error, and prints no configuration, when the Wasm is not
built (`no wasm for ...`), when `deployed.mainnet.incomplete.json` exists
(A.3), when the checkout has uncommitted changes, or when the network is not
mainnet (`--dry-run` is for mainnet only). Everything else it lists under
`not ready:` and exits non-zero after printing the whole report, and the
deploy refuses to start on any of these. When an authority's address is empty
or not a `G...` address, only the `roles.<name>` line appears:

| Message | Fix |
|---|---|
| `depositAsset.code and depositAsset.issuer do not name a classic asset` | Fill in both; the issuer is a `G...` address |
| `no contract at <id>, the Stellar Asset Contract of ...` | Deploy the asset's contract (2.6), or check the issuer |
| `the contract at <id> names itself ..., not ...` | The code or the issuer is wrong |
| `the asset has N decimals; the vault needs 7` | This asset cannot back the kit's share token |
| `the deposit asset's issuer <issuer> has no account on mainnet, so its flags cannot be read` / `could not be read (...), so its flags are unknown` | Check the issuer, or the RPC, and run again |
| `leftoverTo is not an account address` / `is a setup key` | Name an account of yours |
| `leftoverTo <address> has no account on mainnet` | Create that account first |
| `roles.<name> is not an address` / `is a setup key the harness holds` | Name an account of yours |
| `roles.<a> and roles.<b> are one address, which the vault's constructor refuses` | Use two accounts (2.6) |
| `roles.compliance-backup is roles.compliance` | Name a second account |
| `owner is not an account address` / `is a setup key` / `is roles.treasury` / `is roles.compliance` | Name another account (2.6) |
| `guardian: not a multisig: only the master key signs` (or `treasury:`, `attester:`, `compliance:`, `compliance-backup:`) | Set the account up with `npm run multisig` (8.3) |
| `<authority>: <address> is not an account that exists on mainnet` | Create the account first (`"create"` in 8.3), or fix the address |
| `<authority>: locked out: no signer and the master key has weight 0` | The account can no longer sign: use another account (8.3) |
| `<authority>: the master key has weight N`, `losing the heaviest key ...`, `the medium threshold ...`, `the high threshold ... is below the medium threshold ...`, `the low threshold ...`, `guardian needs ...`, `... is a setup key and a signer` | Change the signers or thresholds to the policy (8.2) |
| `<a> and <b> share <address> but need different policies` | Give each its own account |
| `the deployer <deployer> holds ... XLM, and a mainnet deploy needs ... XLM: pay it ... XLM more` | Pay the deployer (4.2) |
| `the wasm was built on this machine and not compared with any reference...` | Build in the container and install with `--compare` (2.2) |

### A.3 The mainnet deploy

- **It stopped before any contract was created** (a refusal, or a failure
  while creating the governance account or before the first contract): no
  incomplete record exists. Fix the cause and deploy again. A governance
  account already created is reused.
- **It stopped after a contract was created.** It leaves
  `scripts/harness/deployed.mainnet.incomplete.json` with the contracts made
  so far. A deploy cannot resume. The next deploy refuses to start until you
  move that file aside; keep it as the list of what exists. Those contracts
  stay on mainnet, unused, under the setup key, with their setup open. The
  deployer has paid for what it sent. Run the dry run, pay the deployer what
  it shows as short, and deploy again for a new set. If the governance account
  ran out of XLM, send it more from any wallet first: the deploy creates it
  only when it is missing.
- **An account could not pay a fee.** The command says what the deployer and
  the governance account hold, and that the account that sent the transaction
  could not pay its fee. Pay it a few XLM from any wallet. Then follow whichever
  of the two points above matches: with no incomplete record, the first; with
  one, the second.
- **The final merge failed.** The set is deployed and the record is right. The
  hand-over's last phase merges the deployer too.

### A.4 The hand-over's refusals

The command stops, names the contract and says
`It repairs nothing; settle this contract by hand first` when it finds
something it did not cause:

- an admin that is neither the setup key nor `owner`;
- an offer to anyone other than `owner`, or any offer on a contract that
  `owner` already administers;
- a setup closed while the setup key was still admin. From there only a
  timelocked `Admin` change can hand that contract over.

Each means someone used the setup key, or the contract's admin, outside the
command. Do not hand that set over: deploy a new one, and find out how the key
was used before you trust the machine that held it.

The command also refuses an RPC that serves another network, an `owner` with
no account, and setup keys that are not the deployment's. If the setup key
cannot pay the fee of an offer, the command says what the governance account
holds: pay it a few XLM from any wallet and run the hand-over again.

**Both setup accounts are gone, but a contract is not handed over,** for
example after a setup account was merged by hand too early. The command names
the contracts and keeps the key file, even with `--delete-keys`. Create the
governance account again by sending XLM to its address, then run the
hand-over again.

**The merges stop after the closes,** when a change made since (a deposit, a
deposit cap, a role, a waiting timelocked change) fails the second
comparison. Merge each remaining setup account into `leftoverTo` by hand. Add
its key from `.env.keys.mainnet` to the Stellar CLI as a named identity first
(`stellar keys add`); never put a secret on the command line:

```sh
stellar tx new account-merge --source-account <identity holding the setup key> \
  --account <leftoverTo> --rpc-url "$RPC" --network-passphrase "$PASS"
```

This command was checked only against `stellar` 27.0.0's help, and has not
been run.

### A.5 A report or a cleared mark already in the oracle

The rule stays: post the first report after the hand-over. But the oracle
accepts reports while setup is open, and a report cannot be removed without a
trace: clearing it leaves a cleared mark, and only a new report removes that
mark. So the owner cannot correct either one, only accept it by its values.

**For a report,** the refusal prints:

- its price, when the oracle accepted it, its expiry, and its proof hash and
  URI;
- who posted it, from the oracle's events since the deploy: the configured
  attester, a setup key, or neither. When no event matches, it says the poster
  is unknown and why;
- what it means while it is valid: it never prices an epoch, since pricing
  needs a report accepted at or after the epoch's close and no epoch closes
  before the vault's setup does. Deposits open once the vault's setup closes,
  if it has not expired by then. The feed shows it already (5.1);
- what it means after it expires: the next report must come at least
  `cooldown_secs` later and stay within the caps of this price. That holds
  until a report inside the caps replaces it, or until governance pauses the
  NAV and clears it, after which a report outside the caps waits one
  governance delay. From then on the cost is time, not funds;
- the option to accept exactly this report:
  `--accept-report <price>@<accepted at>`.

**For a cleared mark,** it prints the price, or that it is unknown, and when
the clear happened. The clear's event names no account; only the oracle's
admin can clear, the setup key until the owner accepted the oracle, the owner
after. The next report waits from the clear: `cooldown_secs` when it is within
the caps of the cleared price, one governance delay otherwise or when that
price is unknown. The option is `--accept-cleared <price>@<cleared at>`.

**Before you accept, check:**

1. **Who posted it.** The configured attester means your own attester reported
   early. A setup key or an unknown account means someone acted on the set
   outside the command: treat it as A.4 says.
2. **The price.** Is it the fund's real NAV? Every report after it must climb
   or fall from it within the caps, one report per cooldown.
3. **The proof hash and URI.** Do they match a valuation you published?
4. **The expiry.** While the report is valid, deposits open as soon as the
   vault's setup closes. To keep them closed until the owner has finished,
   for example to set a deposit cap first, let the report expire before
   signing the vault's last close. That hides nothing from the feed's
   readers, who see it already. The comparison expects no deposit cap until
   the end, so the cap cannot come first. A transaction left unsigned runs
   out after 30 minutes, and running the command again builds a new one.

Then either accept it, or deploy a new set if you do not trust it. To accept,
run the hand-over again with the option and the values exactly as printed:

```sh
CONFIRM_MAINNET=<eight characters> npm run handover -w scripts/harness -- --network mainnet --accept-report <price>@<accepted at>
```

Pass the same option on every later run of the hand-over: the comparison runs
before the first close and again at the end. A run that finds a different
record refuses again. The acceptance covers that one oracle record and nothing
else. When the chain then matches, the command prints
`the oracle's report <value> is accepted as acknowledged`, or the same for the
cleared mark.

### A.6 The claims command

- **The `allow_key` is not signed within its 30 minutes.** The run stops
  before it prints any wallet's transaction. The claims it signed are kept,
  but their key is not allowed. The next run sees that, makes another key,
  signs fresh claims and asks for that key's `allow_key`.
- **A wallet's transaction fails with a bad sequence, or its week runs out.**
  Run the command again. It rebuilds the transaction from the kept claim while
  the claim's key is allowed.
- **A wallet's transaction is refused for its fee.** Run `npm run extend`,
  then the command again, as the refusal says: when the identity code's or the
  registry's lifetime has fallen under 29 days, the first call that touches an
  identity also pays to extend them.
- **A wallet's state cannot be read, or its transaction cannot be built.** The
  command names that wallet, and the others go on. Run it again later.
- **A listed wallet is a setup key, `owner` or a role address.** The whole run
  stops before anything is read. Remove it from `wallets`.
- **A wallet is frozen, or its verifier fails.** The command builds nothing
  for it until the compliance authority lifts the freeze, or the verifier
  answers.
- **An `allow_key` from an earlier run is signed late,** after a later run has
  started. A key whose secret no longer exists gets allowed. That is harmless,
  and the wallets use the newer key's claims.
