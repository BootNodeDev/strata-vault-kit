# Integration Quickstart

This tutorial takes you from a fresh clone of this repository to three things
on Stellar testnet:

- your own vault, with its share token, its oracle, its identity contracts and
  its SEP-40 price feed;
- a contract of yours that reads the vault's share price through the SEP-40
  feed, built from [`examples/sep40-consumer`](../examples/sep40-consumer);
- the SEP-1 file (`stellar.toml`) for the vault's share token.

In our run the commands took about 12 minutes once the tools were installed.
The contract build and the deploy take most of that time. Building the Stellar
CLI in step 2 takes several more minutes, not counted here. Testnet accounts are
funded for free, so nothing here costs money. The kit is pre-release and not
audited: use it on testnet only.

The deploy uses the repository's testnet values. The
[Configuration Guide](./CONFIGURATION.md) explains what each value controls and
how to choose your own.

Each step shows the output of our run. Your ids and hashes will differ, and
`...` marks lines left out.

## Words used here

- **Share token**: the token an investor holds for their part of the vault.
- **Oracle**, **NAV** and **attester**: the oracle is the contract that holds
  the vault's share price, the NAV (net asset value per share). The attester is
  the account that reports that price to the oracle. See
  [The oracle's limits](./CONFIGURATION.md#14-the-oracles-limits).
- **Epoch**: a batch of deposit and redemption requests that the vault prices
  together. See
  [Request lifecycle](./strata-product-and-architecture.md#84-request-lifecycle).
- **SEP-40**: the Stellar standard for price feeds. Other contracts call a
  SEP-40 feed to read a price. See
  [The SEP-40 feed](./CONFIGURATION.md#16-the-sep-40-feed).
- **SEP-1**: the Stellar standard for `stellar.toml`, the file where an issuer
  describes itself and its assets. See
  [Asset metadata (SEP-1)](../README.md#asset-metadata-sep-1).
- **Friendbot**: testnet's free service that funds new accounts with test XLM.
- **Wasm**: the compiled form of a contract, the file the network runs.
- **Unix seconds**: a time written as the number of seconds since 1 January
  1970, UTC.
- **Archive**: contract data has a lifetime that calls extend. When it runs
  out, Stellar archives the data, and a later call must restore it for a fee.
  See the [TTL policy](./kit-spec.md#5-storage-lifetime-ttl-policy).

## Before you start

You need:

- a macOS or Linux terminal;
- internet access, including Stellar's testnet RPC server
  (`soroban-testnet.stellar.org`) and friendbot (`friendbot.stellar.org`);
- git;
- Node.js 22, with the npm it ships;
- rustup, the Rust installer from [rustup.rs](https://rustup.rs).

You install the Rust toolchain and the Stellar CLI in step 2. You do not need
Docker or a local network.

## Step 1: Clone the repository

```sh
git clone https://github.com/BootNodeDev/strata-vault-kit.git
cd strata-vault-kit
```

You should see:

```text
Cloning into 'strata-vault-kit'...
```

Run every command that follows from this directory.

## Step 2: Install the Rust toolchain and the Stellar CLI

```sh
rustup show
rustup target add wasm32v1-none
cargo install --locked stellar-cli@27.0.0
```

`rustup show` prints the toolchain that `rust-toolchain.toml` pins, with the
`wasm32v1-none` target, and installs it if it is missing. It does not install it
on rustup 1.28.0, or when rustup's automatic installation is turned off. If it
says the toolchain is not installed, run `rustup toolchain install` with no
arguments, which installs the pinned toolchain.

`cargo install` builds the Stellar CLI from source. That takes several minutes
and needs a C compiler; the Stellar CLI's
[install guide](https://developers.stellar.org/docs/tools/cli/install-cli) says
how to get one.

Check the two tools the next steps use:

```sh
stellar --version
node --version
```

You should see `stellar 27.0.0` and a Node 22 release:

```text
stellar 27.0.0 (5a7c5fe76530bf4248477ac812fc757146b98cc4)
stellar-xdr 27.0.0 (5262803470be965e42f80023d12fba12808c774a)
xdr (68fa1ac55692f68ad2a2ca549d0a283273554439)
v22.23.2
```

## Step 3: Install the JavaScript dependencies

```sh
npm ci
```

After about a minute you should see:

```text
added 906 packages, and audited 918 packages in 1m
...
62 vulnerabilities (17 low, 22 moderate, 20 high, 3 critical)
```

npm also prints a funding note and this summary of audit findings in the
JavaScript dependencies. This tutorial does not act on it, and it stops no
step. Skip the `npm audit fix` it suggests: it would change the locked
dependency versions.

## Step 4: Build the contracts

```sh
stellar contract build
```

This builds every contract in the repository, the example consumer included.
It took under four minutes in our run. It ends with the consumer:

```text
ℹ️ Build Summary:
   Wasm File: target/wasm32v1-none/release/sep40_consumer.wasm (3961 bytes optimized (original size was 4494 bytes))
   ...
   Exported Functions: 1 found
     • record_price
✅ Build Complete
```

## Step 5: Generate the TypeScript clients

```sh
npm run build:clients
```

The deploy script calls the contracts through these clients. You should see:

```text
> @strata-vault-kit/harness@0.1.0 build:clients
> tsx build-clients.ts

clients generated
```

## Step 6: Deploy your vault to testnet

```sh
HARNESS_NETWORK=testnet npm run deploy -w scripts/harness
```

The deploy creates fifteen accounts and funds them from testnet's friendbot.
Then it deploys every contract, connects them and finishes their setup. It took
under six minutes in our run. You should see:

```text
deploying to testnet (https://soroban-testnet.stellar.org)
account keys in .env.keys.testnet (15 new)
funded 15 accounts; 0 already existed
asset contract CAWBW4KYHQMQZW45LLGOYYXZEKSS4YJUF4BD3Q7UGMUDT3D5UPUB6XE5
...
share_token CCIV7XUU5IKAENWJL2X67NK24MR54IIOTGFFI4KMNUCGWAFH4YFJD6KW
nav_oracle CABECERNF4D2WG3DBFPY5FTUZT25RQ2T7IMZGF4DWEZQCINOY33EVJTR
async_vault CCH74RURUZIT7WJTVBKIBBPWUN5Y2AJKLNOKXURC5A4665SPIRLHZFL7
sep40_feed CD3C4ZUGBGNAV34WJ4VWC7QSSU6JIHMAVAYPUPX7BR76LY2UEO5I777N
...
vault notice set to 120 seconds
vault minimum epoch duration set to 86400 seconds
vault setup finished
health {"addresses_distinct":true,"allowlisted":true,"compliance_bound":true,"compliance_governed":true,"custodian_set":true,"decimals_match":true,"feed_answers":true,"feed_valid":false,"freshness_covers_notice":true,"identity_ready":true,"min_epoch_duration_set":true,"oracle_bound":true,"setup_open":false,"sole_token_manager":true,"token_bound":true,"vault_unfrozen":true}
sep40_feed follows the vault
wrote deployed.testnet.json
updated environments.toml [staging.contracts], deployments/staging.json and the README addresses: commit all three, or the app keeps building against the previous contracts
```

`async_vault` is your vault, `share_token` its share token and `sep40_feed` its
SEP-40 price feed. Step 9 uses the `share_token` and `sep40_feed` ids.

The `health` line is the vault's own check of its setup. Every field is `true`
except two, and both are expected. `setup_open` is `false` because setup is
finished. `feed_valid` is `false` because the oracle holds no price yet. It
turns `true` once the attester reports a price, which step 7 does, and turns
`false` again when that price expires, one hour later on testnet, or while the
NAV is paused. The deploy stops on its own if the vault's wiring is wrong; it
does not check `feed_valid`.

The deploy wrote three things:

- `.env.keys.testnet` holds a new secret key for each of the fifteen accounts.
  Git ignores it. Never share or commit it, and back it up: every later command
  that signs reads it.
- `scripts/harness/deployed.testnet.json` records every contract id and each
  account's public key. It holds no secret.
- Your contract ids in `environments.toml` and in the addresses table of
  `README.md`, and `deployments/staging.json`, which records the commit and
  each contract's code hash. The last line of the output asks you to commit
  all three. That matters when you build the dApp from this clone, which this
  tutorial does not do, and before you deploy again: a testnet deploy refuses
  to start while tracked files have uncommitted changes.

[Section 6 of the Configuration Guide](./CONFIGURATION.md#6-setting-these-values-in-this-repository)
lists the values the deploy sets, such as the notice and the minimum epoch
duration in the output above.

## Step 7: Deploy your consumer and read the price

[`examples/sep40-consumer`](../examples/sep40-consumer/src/lib.rs) is a contract
that reads a SEP-40 feed and records what it finds in an event. It depends only
on the `sep40` crate, never on a kit crate, so it reads any SEP-40 feed. Its one
function, `record_price`, makes three calls on the feed:

```rust
let client = PriceFeedClient::new(e, &feed);
let reading = (
    client.try_decimals(),
    client.try_resolution(),
    client.try_lastprice(&asset),
);
```

Deploy it to testnet and call it against your feed:

```sh
HARNESS_NETWORK=testnet npm run test:sep40 -w scripts/harness
```

The command deploys a new copy of the consumer. Your vault has no price yet, so
the command first has your `attester` account report a price of 1.00 to the
oracle. Then it calls `record_price` and checks that the event holds the feed's
price. You should see:

```text
stdout | sep40-consumer.test.ts > a third-party contract reads the share price through SEP-40 > deploys the consumer
sep40_consumer CBV6A7WBH2T2MTCITD5B53WHOTARJZDMD3YD2NOOB5H2X6LEYZTJZJJM

stdout | sep40-consumer.test.ts > a third-party contract reads the share price through SEP-40 > the feed has a price to read
tx refresh NAV 5ea1e6182d4763ecf610856bca8208b08e443f08782fed15157d01543b3c8626

stdout | sep40-consumer.test.ts > a third-party contract reads the share price through SEP-40 > the consumer records the price in one transaction
tx record_price ee56f6c53c167f7e6937d5635474b34aa5b952bcae6c20ddb4109b0e502964e9

 ✓ sep40-consumer.test.ts (3 tests) 31434ms
     ✓ deploys the consumer  12485ms
     ✓ the feed has a price to read  11359ms
     ✓ the consumer records the price in one transaction  7589ms

 Test Files  1 passed (1)
      Tests  3 passed (3)
```

The `sep40_consumer` line is the id of your contract. The harness does not save
it, so note it down. `tx record_price` is the transaction in which your contract
read the share price through the feed.

## Step 8: Find a public key to read with

The Stellar CLI needs an existing account as the source of every call, even a
read. Print your accounts' public keys:

```sh
HARNESS_NETWORK=testnet npm run keys -w scripts/harness
```

It prints public keys only, never a secret. You should see your fifteen
accounts:

```text
account keys in .env.keys.testnet (0 new)
deployer   GDN4ECE4D4SIVM6DB34O5YMLTAY2R4DRN2FS4NOM7VFKZ4Y3FREF5NRT
...
outsider   GBIVD4DKWPYYNEDPI66SFKGGTBAJIOC7V4TQEDFB3L3F7WXAO3RROH6M
```

Use the `outsider` key, the account the harness itself reads with.

## Step 9: Read the price yourself

Make the same SEP-40 call your contract made. Replace `<outsider>`,
`<sep40_feed>` and `<share_token>`, angle brackets included, with your own
values from steps 6 and 8:

```sh
stellar contract invoke --network testnet \
  --source-account <outsider> \
  --id <sep40_feed> \
  -- lastprice --asset '{"Stellar":"<share_token>"}'
```

You should see:

```text
ℹ️ Simulation identified as read-only. Send by rerunning with `--send=yes`.
{"price":"100000000000000","timestamp":1796129146}
```

The CLI only simulates the call, so it sends nothing and signs nothing. The
price has 14 decimals, so `100000000000000` is 1.00: one share is worth one
unit of the deposit asset. The Configuration Guide defines prices under
[Terms used here](./CONFIGURATION.md#terms-used-here). The timestamp is when the
oracle accepted the price, in Unix seconds.

On testnet a price stays valid for one hour. After that the feed answers no
price, and running step 7 again reports a fresh one.

## Step 10: Generate the SEP-1 file

```sh
HARNESS_NETWORK=testnet npm run sep1 -w scripts/harness
```

The command reads from the chain and sends no transaction. You should see:

```text
wrote scripts/harness/stellar.testnet.toml
note: no previous <clone>/scripts/harness/assetlist.testnet.json; starting at version 1.0. If a list is already hosted, save it at <clone>/scripts/harness/assetlist.testnet.json first.
asset list not written
missing ASSET_LIST_URL: set it in SEP1_OPERATOR
missing ORG_NAME: set it in SEP1_OPERATOR
...
missing redemption_instructions: set it in SEP1_OPERATOR
missing assetlist.org: set ORG_NAME in SEP1_OPERATOR
missing assetlist.domain: set domain in SEP1_OPERATOR
missing assetlist.icon: set image in SEP1_OPERATOR
missing assetlist.provider: set ORG_NAME in SEP1_OPERATOR
```

`<clone>` stands for the full path of your clone. Next to `stellar.toml`, the
command also builds a SEP-42 asset list, a second file that `stellar.toml`
links to once you set `ASSET_LIST_URL` in the `SEP1_OPERATOR` file. The `note`
line says no earlier list exists, so the list's version starts at 1.0. The list
needs your organization's details too, so the command does not write it yet
(`asset list not written`); the `missing assetlist` lines name what it lacks.
The other `missing` lines name the fields of `stellar.toml` that only you can
fill, such as your organization's name and website.

Open `scripts/harness/stellar.testnet.toml`. Its `[[CURRENCIES]]` entry
describes your share token, read from the chain:

```toml
# SEP-40 price feed: CD3C4ZUGBGNAV34WJ4VWC7QSSU6JIHMAVAYPUPX7BR76LY2UEO5I777N
[[CURRENCIES]]
code = "bvUSDC"
contract = "CCIV7XUU5IKAENWJL2X67NK24MR54IIOTGFFI4KMNUCGWAFH4YFJD6KW"
status = "test"
display_decimals = 7
name = "Strata Vault USDC"
desc = "<desc>"
image = "<image>"
is_asset_anchored = true
anchor_asset_type = "<anchor_asset_type>"
anchor_asset = "<anchor_asset>"
# proof hash: 54d27dff8993d6f4515a9140f714a42c7dc7198de2244f442782ab17ef8da237
# accepted at: 2026-12-01T12:45:46.000Z
attestation_of_reserve = "https://raw.githubusercontent.com/BootNodeDev/strata-vault-kit/main/docs/evidence/sample-valuation.md"
redemption_instructions = "<redemption_instructions>"
```

`attestation_of_reserve` links the proof behind the price step 7 reported. Each
value in angle brackets, such as `<desc>`, is a placeholder for a field from
the `missing` lines.

## What you have now

| What | Where |
|---|---|
| Your vault and its contracts on testnet | The ids in `scripts/harness/deployed.testnet.json` |
| The secret keys of its fifteen accounts | `.env.keys.testnet` |
| Your SEP-40 consumer on testnet | The `sep40_consumer` id from step 7 |
| The consumer's source | `examples/sep40-consumer/src/lib.rs` |
| The share token's SEP-1 file | `scripts/harness/stellar.testnet.toml` |

## Next steps

- Choose the values for your own fund with the
  [Configuration Guide](./CONFIGURATION.md).
- Fill in the `missing` fields and publish the SEP-1 file:
  [Asset metadata (SEP-1)](../README.md#asset-metadata-sep-1) shows the
  operator file that sets them and where to host the result.
- Keep your deployment from archiving: a deployment nobody calls archives
  after 30 days. See
  [Keeping a deployment alive](../README.md#keeping-a-deployment-alive).
- Run the investor flows on your vault: subscription, pricing and claims. The
  [harness README](../scripts/harness/README.md#running-one-scenario) lists
  each scenario and the order they run in.

## If a step fails

- **Step 6 stops with a friendbot or RPC error.** Testnet may be busy. Wait a
  minute and run step 6 again. It reuses the keys it already wrote and does not
  fund an account twice.
- **Step 6 stops and names `deployed.testnet.incomplete.json`.** An earlier
  deploy stopped partway. Delete that file and run step 6 again.
- **Step 9 returns no price.** The price is more than an hour old. Run step 7
  again, then step 9.
