# Test & deploy harness

Deploys the vault contracts to a network and runs integration tests. Before it
closes setup, the deploy sets the vault's custodian, its notice to twice the
network's oracle cooldown, and a minimum epoch duration of one day, so an
outsider can seal an abandoned epoch even if the manager goes silent.

The deploy also sets up the identity contracts. KYC (topic 1) is the one
required claim topic, and the kit's claim issuer is its only trusted issuer.
That issuer accepts claims signed by the `kyc-provider` key. Investors onboard
themselves through the identity registry. Each scenario and `npm run seed`
onboard their holders with a claim signed by that key (`lib/onboard.ts`). No
KYC service runs behind it.

## Usage

```sh
# Create or complete the account keys, without deploying
npm run keys

# Deploy contracts (local or testnet; mainnet is below)
npm run deploy

# Generate the share token's SEP-1 stellar.toml and SEP-42 asset list from a deployment (reads only)
npm run sep1

# Check each authority's multisig, or set it up from multisig.json (a dry run unless --send);
# --network <local|testnet|mainnet> picks the network; off mainnet, --config <roles file> is required
npm run multisig -- verify --network mainnet
npm run multisig -- apply --network mainnet [--send]
npm run multisig -- verify --network testnet --config <roles file>

# Unit tests of the harness itself, no network needed; from a fresh clone, run
# `stellar contract build && npm run build:clients` at the repo root first
npm run test:unit
```

CI runs these in the `js` job through the root `npm run test`. The unit tests
read the generated TypeScript clients; see
[Console and script tests](../../README.md#console-and-script-tests).

`npm run deploy:feed` adds a SEP-40 feed to a set deployed before the feed
existed. A set deployed by the current harness already has its feed, and
`deploy:feed` refuses it. It reads every other contract already in the record
and deploys only the feed, bound to that record's vault, then writes the
updated record. On testnet it checks first and deploys nothing unless the
checkout has no uncommitted changes and is at the commit the set was deployed
from. A testnet set whose record has no commit is too old for it: redeploy the
whole set with `npm run deploy`. When it runs on testnet, it also updates
`environments.toml`, `deployments/staging.json` and the README addresses
table. `npm run extend` covers the feed like any other contract in the record:
it needs no changes once the feed is in it.

`npm run extend` pays with the account in `STELLAR_ACCOUNT`, which takes a
stellar CLI identity name or a secret key. Give it a name. A secret key in an
environment variable can be read by other processes of the same user, and one
typed on the command line stays in the shell history. Add the paying account
once with `stellar keys add <name> --secure-store`, which keeps its key in the
operating system's credential store, then run, from the repository root:

```sh
STELLAR_ACCOUNT=<name> npm run extend -w scripts/harness
```

`extend` does not read `.env.keys.<network>`. The scripts that sign do, and
`npm run keys` and `npm run deploy` set that file to mode 600, so only its
owner can read or write it.

```sh
# Run test suites
npm run test:happy-path
npm run test:guards

# The redemption queue on a seeded deployment (`npm run seed`); prints each
# transaction as `tx <label> <hash>`
npm run test:queue

# Deploys the sep40-consumer example and reads the feed through it,
# attesting a fresh NAV first if the current one is stale; prints its
# contract id and `tx record_price <hash>`
npm run test:sep40

# A wind-down on a vault it deploys for itself; local network only
npm run test:wind-down

# A hand-over, the onboarding with claims and their renewal, on a set it
# deploys for itself that leaves setup open; local network only
npm run test:handover

# A 2-of-3 account passes a contract require_auth with two signers and fails
# with one; testnet (HARNESS_NETWORK=testnet)
npm run test:multisig
```

`HARNESS_NETWORK` or `--network` picks the network: `local` (the default),
`testnet` or `mainnet`. When both are given they must agree. On `mainnet` only
the deploy, the hand-over, `multisig`, `claims` and `extend` run (see [Mainnet](#mainnet)).
The deploy, the hand-over, `multisig`, `claims` and `extend` refuse an argument they do not
know, so a mistyped `--dry-run` never runs for real. The seed, `keys`, `sep1`,
`deploy:feed` and the scenarios do not check their arguments. `HARNESS_RPC_URL` replaces the RPC of whichever network
is picked, so the mainnet commands and `extend` first check that the RPC serves
that network.

`HARNESS_CONFIGURATION` picks a named configuration of the local settings:
`default` (the one used when it is unset), `capped` or `paused`
([`lib/configuration.ts`](./lib/configuration.ts)). The deploy records it as
`configuration` in `deployed.<network>.json`, and a scenario refuses a record
made under another configuration than `HARNESS_CONFIGURATION` names, so set the
same value for the deploy and the scenarios that run on it. `test:guards`,
`test:queue` and `npm run seed` refuse any record but a `default` one.
Testnet and mainnet refuse any but `default`. [docs/TESTING.md](../../docs/TESTING.md#configuration-matrix) says
what each one changes and which scenarios CI runs under it.

Each attestation carries the SHA-256 of `docs/evidence/sample-valuation.md` and
a URL to it: the copy on `main`, or `PROOF_URI` when set.

### Running one scenario

The scenarios share the deployment in `deployed.<network>.json`, so each one
starts from what earlier runs left there. CI runs them in this order on a new
local network: `deploy`, `test:happy-path`, `test:sep40`, `test:guards`,
`test:wind-down`, `test:handover`. `test:handover` deploys a throwaway set of
its own, but still needs the generated clients of the main deploy.

`test:happy-path`, `test:sep40`, `test:guards` and `test:wind-down` each pass
right after `npm run deploy`. What each one expects:

- `test:happy-path` expects the holders to hold no USDC yet. Run it before
  `test:guards` and `npm run seed`, which pay them.
- `test:happy-path` and `test:guards` price their epochs at a NAV of 2.00,
  and move the oracle there first. The oracle takes a fall of any size, but refuses a rise of more than
  10% over its last report (`max_up_bps`), even a stale one. From a lower
  price they climb in 10% steps, one per oracle cooldown (5 seconds locally,
  60 on testnet). From 1.00 that takes eight reports, about eight minutes on
  testnet, so the hook that climbs gets time for the slowest climb, from the
  band's floor, on top of the usual five minutes.
- `test:sep40` reads whatever price the feed holds. When the feed is stale it
  posts the last price again, or 1.00 when there is none.
- `test:wind-down` deploys a vault of its own and leaves the deployment alone.

`test:queue` does not pass after `deploy` alone: it redeems shares that
`test:queue` does not pass after `deploy` alone: it redeems shares that
`npm run seed` gives holder-2. The seed gives holder-1 and holder-2 shares
only while neither holds shares or has a redemption pending: it subscribes
them in the open epoch and prices it at a NAV of 1.00. Run it again after it
stops partway, and it finishes that subscription instead of depositing again.
Each `test:queue` redeems shares from holder-2 that a later seed does not
replace, so run `npm run seed`, then `test:queue`, once on a new deployment.
The seed leaves requests in the open epoch on purpose, and `test:queue` seals
and prices that epoch before it starts. CI runs `deploy`, `seed` and
`test:queue` on a local network of their own, in the `configurations` job.

CI runs these under the `default` configuration only:

- `test:guards` expects a minimum epoch duration and a notice above zero.
- `test:sep40` reads the feed, which no configured setting reaches.
- `test:queue` needs the seed, whose deposits pass the `capped` cap; its moves
  are the happy path's, which runs under every configuration.
- `test:handover` checks its own set against the default settings, the only
  ones a mainnet deploy uses.

A scenario that stops partway can leave the NAV paused or an epoch sealed but
not priced. Deploy again before the next run.

## Mainnet

The scenarios, `npm run seed`, `npm run keys` and `npm run sep1` refuse
mainnet before they read a key: they sign with test accounts that exist only
on the local network and testnet. `npm run deploy:feed` refuses it too: a
mainnet set is deployed whole, so it always has its feed.

On mainnet the harness holds two keys, in `.env.keys.mainnet`: `deployer` and
`governance`. Every other role is an address in `scripts/harness/mainnet.json`,
with the deposit asset, `owner`, the account that takes the contracts over,
and `leftoverTo`, the address that receives the setup accounts' leftover XLM.
There, `kyc-provider` is the claim issuer's owner, which can never change. The
file holds public values only. No role, no `owner` and no `leftoverTo` may be
one of the two keys. The vault refuses `treasury` equal to `guardian`, and
`compliance` equal to `treasury`; `owner` becomes governance, so it may be
neither `treasury` nor `compliance`.

Back up two files together, outside the repository, as soon as the deploy
writes them: `.env.keys.mainnet`, the setup keys, and `deployed.mainnet.json`,
the deployment record, which git ignores. The hand-over and `claims` read the
record: the setup accounts, the contracts, their code and the start ledger.
Without it both refuse to start, and no command rebuilds it; most of it is also
in the committed `deployments/production.json`, and the setup accounts'
public keys come from the key file, but it would have to be written by hand.

The deposit asset is its `code` and `issuer`. Take the issuer from the
issuer's own `stellar.toml`, published on its home domain, and compare it with
the account you write. The deploy derives the asset's contract ID from both,
and refuses to start unless a contract is at that ID, names that asset and has
the share token's 7 decimals.

The dry run and the deploy also read the issuer's account flags and print
one line for each: authorization required, revocable, clawback enabled and
immutable, with what each lets the issuer do to the vault's balance. A freeze
or a clawback of the vault's balance is a risk the kit does not remove. The
deploy never refuses on a flag; it refuses only when the issuer's account
cannot be read. The flags go into the deployment record and
`deployments/production.json`.

They also print a block of what is fixed for good once the deploy runs: the
share token's name and symbol (set in `lib/network.ts`), the deposit asset,
the claim issuer's owner and the bindings between the contracts. Read it
before deploying: no one can change any of these afterwards.

### Deploy

1. Fill in `mainnet.json` and commit it: a mainnet deploy refuses uncommitted
   changes.
2. `npm run deploy -- --network mainnet --dry-run` creates the two keys if
   they are missing. It prints their public keys, the configuration, the
   asset's code, issuer and contract ID, the balance the deployer needs, and
   what is not ready yet. It sends nothing. It exits 0 only when the report
   ends `ready: the deploy would start now`, and exits non-zero after printing
   the full report when anything is listed under `not ready:`. The required
   balance, 330 XLM, is set in `lib/network.ts`; estimate the deploy's cost
   again before a real deploy, since fees and rent change.
3. Pay the deployer that balance, from any wallet.
4. Build the Wasm in the container and compare it with CI's hashes for the
   commit, saved as in
   [Checking a deployment against the source](#checking-a-deployment-against-the-source):
   `npm run build:reproducible -- --compare ci-hashes.log --install`. The
   deploy refuses any other Wasm, so anyone can check the deployment against
   the source.
5. Read the commit you mean to deploy with `git rev-parse --short=8 HEAD`,
   and deploy with those eight characters:

   ```sh
   CONFIRM_MAINNET=<eight characters> npm run deploy -- --network mainnet
   ```

   Without `--network mainnet`, or with a value other than the checked-out
   commit, the deploy refuses.

There is no faucet. The deploy checks the deployer's balance first, creates
the governance account from it with 5 XLM, deploys and wires the set, writes
`[production.contracts]` and `deployments/production.json`, then merges the
deployer's leftover XLM into `leftoverTo`. The deposit asset already exists:
the deploy reads it and creates or mints nothing.

What the deploy leaves: the governance setup key is admin of seven contracts
(the vault, the oracle, the share token, compliance, the identity registry,
the identity verifier and the claim topics), and every setup is still open.
While setup is open, the admin's changes take effect at once, with no
timelock: until the hand-over, whoever holds `.env.keys.mainnet` controls the
whole set. The claim issuer allows no signing key yet. The vault takes no
deposit until its setup closes.

If the deploy stops half-way, it leaves `deployed.mainnet.incomplete.json`
with the contracts it created, and the next deploy refuses to start until
you move that file aside. Those contracts stay on the network, unused. The
deployer has paid for what it sent: run the dry run again, pay the deployer
what it shows as missing, and deploy again for a new set.

If the deployer's final merge fails after the record is saved, the set is
deployed and the record is right. The hand-over's last step merges the
deployer too.

### Hand-over

Between the deploy and the hand-over, commit what the deploy wrote:
`environments.toml` (`[production.contracts]`) and
`deployments/production.json`. `deployed.mainnet.json` stays git-ignored.
The hand-over and `claims` check the confirmation against the commit
checked out when they run and do not refuse uncommitted changes, so read
`git rev-parse --short=8 HEAD` again after that commit and use the new value.

`npm run handover -- --network mainnet` moves the seven contracts from the
setup key to `owner` and closes their setups. It asks for `CONFIRM_MAINNET`,
checked before it reads a key: the first eight characters of the commit
checked out when the command runs, which is not the deploy's once its records
are committed. It refuses an RPC that serves another network. `--dry-run`
prints the next steps from what the network shows now, and how the chain
differs from the configuration, and sends nothing.

1. The setup key offers each contract to `owner` (`transfer_admin_role`). The
   harness signs and sends these seven itself. Each offer lasts seven days
   (120,960 ledgers), capped at the network's maximum entry lifetime less one
   ledger.
2. The owner's wallet signs fourteen transactions, one at a time: it accepts
   each contract (`accept_admin_transfer`), then closes each setup
   (`finish_setup`), the vault last. For each one the command prints the
   unsigned transaction, its hash, a description decoded from the transaction
   itself (contract, function, source, fee, validity end), a Stellar Lab link
   that opens it for signing with a wallet extension, a Ledger or a Trezor,
   and a Stellar CLI line for a Ledger. Check that the hash the wallet shows
   is the printed one. Each transaction is valid for 30 minutes, and the
   command refuses one whose fee is above 1 XLM. It then watches the contract
   the transaction changes, and the transaction's hash: a failure of the
   printed transaction is reported at once, with the network's result code.
   A step counts as done when its effect shows on the contract, even if the
   wallet rebuilt or re-signed the transaction and it landed under another
   hash; the command says so.
3. Once the owner has accepted all seven, and before the first close, the
   command compares the chain with `mainnet.json` and the deployment record:
   every role holder on the vault, the oracle and the share token, the
   custodian, the notice, the minimum epoch, the deposit cap, the wind-down
   delay, pauses, the oracle's settings, its report and any cleared report
   (a cleared report would make the first report wait), the share supply, the
   bindings between the contracts, compliance's modules, the claim topics and
   trusted issuers, the verifier's protocol addresses, and any timelocked
   change waiting. A setup key could have changed any of these at once while
   setup was open. On any difference it stops and names it, grouped by
   contract. Where that contract's setup is still open, the owner, now its
   admin, can correct the difference directly; where it has closed, only
   through the timelock. The SEP-40 feed is never handed over: its vault is
   fixed when it is made, so a feed bound to another vault cannot be
   corrected and must be deployed again. `npm run deploy:feed` refuses
   mainnet, so on mainnet that means deploying the whole set again. A re-run
   continues once the chain matches. The deploy leaves the oracle without a
   report, so post the first NAV after the hand-over.

   Two differences cannot be undone while setup is open. The oracle accepts
   reports during setup, and a report, once stored, can only be cleared,
   which leaves a cleared mark that only a new report removes. For a report,
   the command prints its price, when the oracle accepted it, its expiry, its
   proof hash and URI, and who posted it, found from the oracle's events since
   the deploy: the configured attester, a setup key, or neither. When the
   poster is not the configured attester, it says so on a line of its own.
   When no event matches, it says the poster is unknown and why, and names
   the current attester only as that. For a cleared mark, it prints the price
   and the time of the clear; the clear's event names no account. For either,
   it says what the record means. Until it expires, a report keeps the
   oracle's feed valid. It never prices an epoch, since pricing needs a report
   accepted at or after the epoch's close and no epoch closes before the
   vault's setup does. The SEP-40 feed already shows that price to its
   readers, as it does whenever the oracle is valid and no wind-down is
   active. What waits for the vault's setup to close is deposits: once it
   closes, they open while the feed is valid. To keep deposits closed until
   the owner has finished, for example to set a deposit cap first, let the
   report expire before signing the vault's last close. After it expires,
   and for a cleared mark, the cost is the wait for the next report, time and
   not funds. It then prints the option to accept exactly that record:
   `--accept-report <price>@<accepted at>` or
   `--accept-cleared <price>@<cleared at>`, with the values as printed. A run
   that finds another record refuses again. The acceptance covers those two
   records only, in both comparisons; every other difference must still be
   corrected.
4. When all seven are under `owner` with setup closed, it checks the vault's
   `health()`, that no offer is pending, and compares the chain again. Only
   then does it merge the governance account into `leftoverTo`, and the
   deployer's account too if it still exists. Once both setup accounts are
   gone, the hand-over is over: a later run, `--delete-keys` included, does not
   compare the chain again, since a live set is expected to change.

The verifier's protocol addresses cannot be read from a view, so the command
lists them from the verifier's events since the deploy's first ledger, page
by page up to the latest ledger (an RPC scans a bounded window of ledgers per
call). An RPC keeps events for a limited time (Stellar's RPC keeps seven days
by default): run the hand-over within that time, or point `HARNESS_RPC_URL` at
an RPC that keeps the deploy's ledgers. If the events cannot be read to the
end, the command stops.

The command never asks for a key of the owner. It can be stopped and run
again at any point: it reads the network and carries on from there. An offer
that expired is made again. A transaction that was not signed in time is
built again. It refuses, naming the contract, anything it did not cause: an
admin that is neither the setup key nor `owner`, an offer to anyone else, or a
setup closed under the setup key.

When both setup accounts are gone, `.env.keys.mainnet` holds no key of any
use: run again with `--delete-keys` to delete it. The command never deletes
it while either account exists. If a merge fails, run the command again: it
retries the merges, but only while the second comparison still passes. Any
change made after the closes stops it: a deposit, a deposit cap, a role
changed, a timelocked change waiting. Then merge each remaining setup account
into `leftoverTo` by hand. Add its key from `.env.keys.mainnet` to the Stellar
CLI as a named identity first, and never put a secret on the command line:

```sh
stellar tx new account-merge --source-account <identity holding the setup key> \
  --account <leftoverTo> \
  --rpc-url <the mainnet RPC> \
  --network-passphrase "Public Global Stellar Network ; September 2015"
```

On the local network the hand-over runs in its own scenario,
`npm run test:handover`, on a throwaway set that leaves setup open. The
command refuses testnet, where the deploy closes every setup under the
harness's governance key, which the scenarios sign with.

### Multisig

`npm run multisig -- verify|apply` makes each authority a native Stellar
multisig account and checks that it is one. The authorities are governance
(`owner` in `mainnet.json`), guardian, treasury, attester, compliance and
`compliance-backup` (`roles["compliance-backup"]`, held to the compliance
policy). Both
commands read their addresses from `mainnet.json` on mainnet. Off mainnet they
refuse to run without `--config <roles file>`, and refuse `mainnet.json` itself,
so a created address never overwrites it. Both take `--network` (`local`, the
default, `testnet` or `mainnet`); `--file` and `--send` belong to `apply`, and
`verify` refuses them.

`verify` reads each account from the chain and writes nothing. It exits
non-zero, naming the authority and the rule, when: the master weight is above
0; the signers left after losing any one key cannot reach the high threshold;
the account misses its authority's policy (high is at least medium for all of
them); two authorities with different policies share an account; or a deploy
setup key is a signer. Setup keys are checked on mainnet only: those of
`deployed.mainnet.json` and of `.env.keys.mainnet`. The policy is in
[docs/CONFIGURATION.md](../../docs/CONFIGURATION.md#13-the-five-authorities).

`apply` reads `multisig.json` (`--file <file>` names another; copy
`multisig.example.json`). Per authority it holds `account`, an existing
address or `"create"`, `signers` (public keys and weights, at most 20) and
`thresholds` (`low`, `medium`, `high`). It holds no secret. `apply`:

- refuses a setup that fails `verify`'s rules, and an account that has a signer
  the file does not name: it never removes a signer;
- prints each account's signers and thresholds before and after, and the XLM it
  needs. It sends nothing without `--send`; on mainnet `--send` also asks for
  `CONFIRM_MAINNET`, as the hand-over does;
- sends one transaction per account that adds the signers, sets the
  thresholds and sets the master weight to 0. The master key signs it, with its
  secret in `MULTISIG_SECRET_<AUTHORITY>` (for example
  `MULTISIG_SECRET_GOVERNANCE`). If the master key cannot reach the high
  threshold, the account is already a multisig: the command refuses it, and its
  signers change it (for example in Stellar Lab);
- with `"create"`, only before a deploy (on mainnet, neither `deployed.mainnet.json` nor `deployed.mainnet.incomplete.json` present),
  funds a new account from `MULTISIG_FUNDER_SECRET` (on a network other than
  mainnet, without it, friendbot funds the account and the new key signs the
  setup), sets it up in the same transaction, discards the new key and writes
  the address into the roles file (`owner` for governance). Replace `"create"`
  in `multisig.json` with that address before any rerun, or the rerun funds a
  second account. If the send fails after `creating <address>`, the transaction
  may still land: check the address on chain and, if it has the signers, put it
  in both files;
- refuses to change the owner while a deploy setup account still exists on
  mainnet, so the hand-over comes first, and refuses two authorities named on one
  existing account;
- runs `verify` on the accounts it changed after sending, and skips the mainnet
  confirmation when no account has a change to send;
- writes each created address into the roles file and says so.

[Runbook section 8](../../docs/DEPLOYMENT_RUNBOOK.md#8-making-each-authority-a-multisig)
gives the order and a testnet drill.

The mainnet deploy runs `verify` on guardian, treasury, attester,
compliance and compliance-backup before it deploys anything, and refuses unless
all five pass; its dry run lists the failures under `not ready:` and exits
non-zero. Governance is left out: it becomes a multisig after the hand-over.

### Onboarding the demonstration wallets

After the hand-over, `npm run claims -- --network mainnet` onboards the
team's test wallets listed under `wallets` in `mainnet.json`. It asks for
`CONFIRM_MAINNET` as the hand-over does (the commit checked out when it runs),
checked before anything is read, and `--dry-run` prints each
wallet's state and what a run would do, and signs, writes and sends nothing.
The claims are demonstration claims: no KYC service stands behind them. A
listed wallet may not be a setup key, the owner, or any role address.

1. The command reads each wallet from the chain: its account, its identity,
   whether the verifier the share token uses accepts it, whether the share
   token has frozen it, when its claim ends, and its trustline. It builds
   nothing for a frozen wallet or one whose verifier fails instead of
   answering.
2. If any wallet needs a claim, it makes a signing key in memory, signs the
   claim of every such wallet with it, and drops the secret before it prints
   or writes anything. It keeps only public data in
   `deployed.mainnet.claims.json` (git-ignored): every key's public part and
   each wallet's latest claim.
3. The claim issuer's owner (`kyc-provider`) signs one `allow_key` for that
   key. The command prints it as the hand-over prints its transactions, and
   waits for it to land.
4. For each wallet, it prints an unsigned `onboard` transaction with the
   wallet as source, or an `add_claim` when the wallet already has an
   identity whose claim lapsed or is refused. Each one shows its fee (an
   `onboard` costs about 0.17 XLM on mainnet today; the command refuses one
   above 2 XLM) and the end of its claim, and is valid for a week. The
   command prints them all and exits. An `onboard` also pays to extend the
   identity code and the registry when their lifetime has fallen below 29
   days; `npm run extend` keeps them well above that. If a wallet's transaction
   is refused for its fee, run `npm run extend`, then the command again. On a new local network, whose fees are about
   twice mainnet's, the first `onboard` costs about 2.05 XLM for that reason.

The order for a wallet's holder:

1. Create the account and fund it: 1 XLM for the account's own minimum
   balance, 0.5 XLM more for the trustline it adds later, and the
   transaction fee. The identity is a contract, not an account, so it needs
   no reserve; its storage rent is part of that fee (about 0.17 XLM today).
2. Once the operator has run the command, sign and send the printed
   transaction before any other transaction from this wallet. Its sequence
   number was fixed when it was built, so another transaction first makes it
   fail with a bad sequence.
3. Then add the trustline to the deposit asset.

If the transaction fails with a bad sequence, or its week runs out, the
operator runs the command again: it rebuilds the transaction from the kept
claim, with no key and no new `allow_key`, as long as the claim issuer
allows that claim's key. A kept claim is used only while its key is allowed at
the moment of the run; otherwise the run signs a fresh claim with a key of its
own and says so. The only `allow_key` a run ever builds is for the key it made
itself, so the command never asks the owner to allow an earlier key, removed
or not. One consequence: if the owner signs an `allow_key` printed by an
earlier run after a later run has started, a key whose secret no longer
exists gets allowed. That is harmless, and the wallets use the newer key's
claims. Run it again also to see who has signed. A wallet whose state cannot
be read, or whose transaction cannot be built, is reported by address and the
others go on. A listed wallet that is a setup key, the owner or a role address
stops the whole run before anything is read.

A claim is valid for 365 days from signing. When it lapses, the verifier
refuses the wallet. The vault then refuses its deposit requests. A deposit it
requested earlier and that has been priced but not claimed converts at
claim: the vault mints the shares to itself and queues them as the holder's
redemption in the open epoch, so the holder is paid in cash at the next
price (in a wind-down the shares join the wind-down entitlement instead).
The holder can still cancel a deposit request and request or claim
redemptions. To renew, run the command again: it signs a fresh claim and the
holder signs `add_claim`.

What the key could do, and why it lives for one run: the claim issuer
accepts a claim from any key its owner allowed, and `onboard` needs only the
wallet's own signature. So whoever held the secret could onboard any wallet,
not only the listed ones. Each key therefore exists only during the run that
signs with it; its secret is never in a file, an environment variable, a log
or the terminal, and no one can use it again. Old keys stay allowed on chain
and are harmless. If the claim issuer's owner calls `remove_key` for one,
every claim that key signed stops verifying, and those wallets are refused
until they hold a claim from another allowed key. A wallet added to
`wallets` later, or a lapsed claim, needs a new key in a new run, and the
claim issuer's owner signs one more `allow_key`.

### Keeping it alive

`npm run extend` is the one maintenance command that runs on mainnet, paid by
the operator's own funded identity in `STELLAR_ACCOUNT`:

```sh
STELLAR_ACCOUNT=<identity> npm run extend -w scripts/harness -- --env production
```

It restores what has archived and extends each instance, the Wasm it runs, the
identity Wasm and each pending change: by 120 days on mainnet, and 30 days on
the local network and testnet. `--days <n>` sets another length, and an
extension past the maximum entry lifetime the network reports is refused
before anything is sent.

## Account keys

The harness signs with fifteen accounts: `deployer`, `governance`, `manager`,
`treasury`, `guardian`, `compliance`, `compliance-backup`, `attester`,
`custodian`, `issuer`, `kyc-provider`, `holder-1`, `holder-2`, `holder-3` and
`outsider`. Their secret keys live in `.env.keys.<network>` at the repository
root, one line per account.

`compliance-backup` holds the share token's `compliance` role as a cold spare
and signs nothing in the tests. `kyc-provider` owns the claim issuer, and its
key signs the test investors' KYC claims.

A key file made before `kyc-provider` existed has no line for it. Run
`npm run keys`, or deploy, to add it.

- The first deploy creates the file, with a new key for every account.
- Later deploys reuse the keys in the file. A deploy adds a key only for an
  account that has none, and never replaces one.
- A deploy does not fund an account that already exists on the network, and
  reuses the deposit asset contract the issuer already has.
- `npm run keys` creates or completes the file without deploying, and prints
  each account's public key. It never prints a secret.

Back the file up, and never commit it. Git ignores it, so `git clean -x`
deletes it.

To use a key you already hold for one account, write its line before the first
deploy, then let `npm run keys` add the others. Open `.env.keys.testnet` at the
repository root in an editor, creating it if it is missing, and add the line
`HOLDER_1_SECRET=S...`. An editor keeps the key out of the shell history.
Then, from the repository root:

```sh
HARNESS_NETWORK=testnet npm run keys -w scripts/harness
```

`npm run keys` sets the file to mode 600 whether or not it changes it.

Each line is the account name in capitals, with `_` for `-`, then `_SECRET`:
`DEPLOYER_SECRET`, `HOLDER_1_SECRET`, `OUTSIDER_SECRET`. The harness stops and
names the line if a secret is not a valid Stellar secret key, an account
appears twice, or two accounts share a key. Lines it does not know stay in the
file.

## Deployment records

`deployed.<network>.json` records the deployed contract IDs and each account's
**public** key. It holds no secret key. `.env.keys.<network>` is the only
harness file that does. Every script that signs reads it, and stops if a key
there is not the one the deployment was made with.

Records written by older versions of the harness also hold each account's
secret key. Keep a record while you still use its deployment. Make sure
`.env.keys.<network>` holds the same keys (copy any missing one from the
record's `secret` field, as `HOLDER_1_SECRET=S...`), then remove the `secret`
fields. Delete old timestamped records you no longer need.

A new deploy keeps the previous record as
`deployed.<network>.<timestamp>.json`, named after the time of that deploy,
instead of overwriting it. Git ignores these files too.

A deploy that stops after creating a contract leaves
`deployed.<network>.incomplete.json` with the IDs created so far. The next
deploy stops and names it; move or delete it to deploy a new set. The last
complete record is left alone.

A testnet deploy also writes `deployments/staging.json` at the repository
root. Commit it with `environments.toml`. It holds the commit, how the Wasm
was built, the ledger the deploy started at, each contract's ID with the
SHA-256 and size of its Wasm, and the asset's ID. A deploy beyond the local
network refuses to start from a checkout with uncommitted changes, because
that commit could not rebuild its Wasm. The refusal names the changed files.
The local development tooling (`npm start`, `stellar-scaffold build`)
rewrites `package-lock.json` when it installs the generated clients: restore
it with `git restore package-lock.json` rather than committing it.

Before it writes any client, `scripts/generate-clients.mjs` hashes the Wasm
each ID runs on the network. When a hash differs from this file, it stops and
names the contract and both hashes. When an ID is not in the file, runs no
Wasm, or is not the recorded asset, it stops and names the contract and the
ID.

### Checking a deployment against the source

The record keeps `commit`, the commit checked out when the deploy ran, and
`wasmHashes`, the SHA-256 of each Wasm file it deployed. The deploy does not
rebuild, so build right before you deploy. With `uncommittedChanges: true`,
the commit alone cannot reproduce the build. On the local network, a feed
added later with `npm run deploy:feed` can be built at its own commit: rebuild
`sep40_feed` at `feedCommit` (and check `feedUncommittedChanges` the same
way). On testnet, `deploy:feed` runs only at the set's commit, so `feedCommit`
equals `commit`.

The record and `deployments/<environment>.json` also keep `wasmBuild`, how
the deployed Wasm was built. `native` means it was built on the deploying
machine. `container` means the build container built it, and gives the
reference it was compared with: `comparedWith`, its name, and
`comparedWithSha256`, its SHA-256. A record without `wasmBuild`, the current
testnet one included, comes from an older harness and was built natively. A
native build matches a container rebuild only if it was made on Linux x86_64:
a macOS build of the same commit gives other hashes for eight of the ten
contracts. The next testnet deploy made from a container build will match.

To rebuild, use the build container. It runs on any machine with git,
Node.js and Docker, and needs no `npm install`. Compare it with the hashes CI
printed for the same commit, in the `wasm-hashes` job of a run started by a
push to `main`, `feedback` or `tranche-3`. A pull request's run builds the
merge of the branch into its base, not the branch's own commit, so its
hashes are for another commit.

```sh
git checkout <commit>
gh run list --commit <commit> --workflow build.yml --event push   # the run ID
gh run view <run id>                                               # the wasm-hashes job ID
gh run view --job <job id> --log > ci-hashes.log
npm run build:reproducible -- --compare ci-hashes.log
```

The command builds the commit's contracts the way CI does: in a Linux x86_64
container pinned by digest, with the Rust toolchain from `rust-toolchain.toml`,
the stellar CLI version CI installs, and `stellar contract build`. It prints
the SHA-256 of each Wasm file and leaves the files in `target/reproducible`.
With `--compare`, it checks them against a `sha256sum` list such as CI's log,
`deployments/<environment>.json`, or a record such as `deployed.testnet.json`,
and exits with an error on any difference. It builds only what is committed:
uncommitted changes are left out. The first run takes a few minutes.

It was run in full on an Intel Mac, where the container runs without
emulation. On an Apple Silicon Mac, Docker has to emulate x86_64. Only the
stellar CLI and its optimizer were checked under emulation, so a full run on
Apple Silicon is untested.

CI runs the same command on every code change and fails if the container's
hashes differ from CI's own build.

A comparison is only as independent as its reference. CI's published hashes,
or a manifest written by someone else's deploy, come from another build. A
list written from the same container build proves nothing about it. The
deploy's message and `wasmBuild` name the reference and its SHA-256, so a
reader can judge it.

To deploy Wasm whose hashes equal CI's, compare the container build with
CI's hashes for the same commit and install it where the deploy uploads
from:

```sh
npm run build:reproducible -- --compare ci-hashes.log --install
```

`--install` works only with `--compare`, and copies nothing unless every
file the reference names is equal. It copies those files into
`target/wasm32v1-none/release` and writes `reproducible-build.json` there,
with the commit, the reference and its SHA-256, and each file's hash. The
deploy then prints `wasm from the container build of commit <commit>,
compared equal with <reference>`, and records `wasmBuild`. It refuses to
start if a file no longer has the recorded hash, for example after a
`stellar contract build` on this machine, or if the checkout is at another
commit. Run the command again, or delete `reproducible-build.json` to deploy
this machine's build. During the deploy, each upload must give the network
the hash the deploy checked; if a file changes meanwhile, the deploy stops
before it creates anything from that code. A mainnet deploy uploads only a
compared container build; its dry run lists any other Wasm among the reasons
the deploy would not start.

Equal hashes prove that the recorded Wasm is what the commit's source builds
to with the pinned tools. They do not prove that the network runs that Wasm
(see below) or that the source is safe. The check also trusts what it
downloads. The base image is pinned by digest. The system packages are
pinned by an Ubuntu snapshot date, except `ca-certificates`, which comes from
the live archive so that apt can reach the snapshot over HTTPS; it only
checks certificates and never reaches the Wasm. rustup and the stellar CLI
are pinned by SHA-256. The toolchain is pinned by version, and rustup checks
it against the Rust project's published hashes. Each crate is pinned by its
checksum in `Cargo.lock`, and the build stops if it would change that file.
Every build starts from a fresh container and downloads the crates again.

To check what the network runs, which needs no rebuild:

```sh
stellar contract fetch --id <id> --rpc-url <rpc> \
  --network-passphrase "<passphrase>" --out-file fetched.wasm
shasum -a 256 fetched.wasm
```

Run `stellar contract fetch --help` for the current flags. CI prints the
hash of each contract in its main build, built on Linux x86_64.

Test reports write to `runs/<network>.json`.
