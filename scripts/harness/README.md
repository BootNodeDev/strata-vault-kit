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

# Unit tests of the harness itself, no network needed
npm run test:unit
```

CI runs these in the `js` job through the root `npm run test`.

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
```

`HARNESS_NETWORK` picks the network: `local` (the default) or `testnet`. Only
the deploy runs on `mainnet` (see [Mainnet](#mainnet)).

Each attestation carries the SHA-256 of `docs/evidence/sample-valuation.md` and
a URL to it: the copy on `main`, or `PROOF_URI` when set.

### Running one scenario

The scenarios share the deployment in `deployed.<network>.json`, so each one
starts from what earlier runs left there. CI runs them in this order on a new
local network: `deploy`, `test:happy-path`, `test:sep40`, `test:guards`,
`test:wind-down`.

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
`npm run seed` gives holder-2. The seed subscribes the holders only while
epoch 1 is open, so run `npm run seed` right after `npm run deploy`, then
`test:queue`. The seed leaves requests in the open epoch on purpose, and
`test:queue` seals and prices that epoch before it starts.

A run that stops partway can leave the NAV paused or an epoch sealed but not
priced. Deploy again before the next run.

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

The deposit asset is its `code` and `issuer`. Take the issuer from the
issuer's own `stellar.toml`, published on its home domain, and compare it with
the account you write. The deploy derives the asset's contract ID from both,
and refuses to start unless a contract is at that ID, names that asset and has
the share token's 7 decimals.

### Deploy

1. Fill in `mainnet.json` and commit it: a mainnet deploy refuses uncommitted
   changes.
2. `npm run deploy -- --network mainnet --dry-run` creates the two keys if
   they are missing. It prints their public keys, the configuration, the
   asset's code, issuer and contract ID, the balance the deployer needs, and
   what is not ready yet. It sends nothing. The required balance, 350 XLM, is
   set in `lib/network.ts`; estimate the deploy's cost again before a real
   deploy, since fees and rent change.
3. Pay the deployer that balance, from any wallet.
4. Read the commit you mean to deploy with `git rev-parse --short=8 HEAD`,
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

`npm run handover -- --network mainnet` moves the seven contracts from the
setup key to `owner` and closes their setups. It needs the same
`CONFIRM_MAINNET` as the deploy, checked before it reads a key. It refuses an
RPC that serves another network. `--dry-run` prints the next steps from what
the network shows now, and how the chain differs from the configuration, and
sends nothing.

1. The setup key offers each contract to `owner` (`transfer_admin_role`). The
   harness signs and sends these seven itself. Each offer lasts seven days,
   or less if the network keeps temporary entries for less.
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
   setup was open. On any difference it stops and names it. The owner, now
   admin with setup still open, can correct it directly; a re-run continues
   once the chain matches. The deploy leaves the oracle without a report, so post
   the first NAV after the hand-over.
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
retries the merges.

On the local network the hand-over runs in its own scenario,
`npm run test:handover`, on a throwaway set that leaves setup open. The
command refuses testnet, where the deploy closes every setup under the
harness's governance key, which the scenarios sign with.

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
deploy, then let `npm run keys` add the others. From the repository root:

```sh
echo 'HOLDER_1_SECRET=S...' >> .env.keys.testnet
HARNESS_NETWORK=testnet npm run keys -w scripts/harness
```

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
root. Commit it with `environments.toml`. It holds the commit, the ledger the
deploy started at, each contract's ID with the SHA-256 and size of its Wasm,
and the asset's ID. A deploy beyond the local network refuses to start from a
checkout with uncommitted changes, because that commit could not rebuild its
Wasm.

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

Rebuild and compare on the same operating system and CPU as the deploy:

```sh
git checkout <commit>
stellar contract build   # stellar-cli 27.0.0, the toolchain in rust-toolchain.toml
shasum -a 256 target/wasm32v1-none/release/*.wasm
```

Each hash should equal the matching entry in `wasmHashes`. A build on
another platform can differ: CI's Linux build and a macOS build of the same
commit hash differently for five of the six contracts, with no build path
in either.

To check what the network runs, which needs no rebuild:

```sh
stellar contract fetch --id <id> --rpc-url <rpc> \
  --network-passphrase "<passphrase>" --out-file fetched.wasm
shasum -a 256 fetched.wasm
```

Run `stellar contract fetch --help` for the current flags. CI prints the
hash of each contract in its main build, built on Linux x86_64.

Test reports write to `runs/<network>.json`.
