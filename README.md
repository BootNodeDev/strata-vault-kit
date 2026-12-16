# strata-vault-kit

White-label tokenized vault on Stellar for assets whose value is attested
rather than traded. Shares are a claim on an off-chain asset, so no price
exists at the moment you act: entry and exit are requests. What you put in
goes into escrow, the next accepted attestation prices it, and you claim the
result.

Each operator deploys, configures and brands an independent instance.

Two rules the contracts enforce:

1. **Only verified wallets can enter** — each investor holds a KYC claim
   signed by a provider the fund trusts, and the platform can delist a wallet
   at once.
2. **A priced claim always pays** — neither a pause, a delisting nor a stale
   valuation can block an already-priced, funded cash claim. A compliance
   freeze holds it until the freeze is lifted.

A request can be cancelled until the vault can read its price. Once an epoch is
sealed, a valid report accepted after the seal closes cancellation, even while
the notice still runs; the epoch is priced once the notice ends. If that report
expires, or the NAV or the vault is paused, cancellation opens again. New
deposits are refused while the vault is paused, while the valuation is stale
or the NAV is paused, while an issuer clawback leaves the vault holding less
than its pending deposits, and once a wind-down is proposed.

## Documentation

- [Product and architecture](./docs/strata-product-and-architecture.md) — what
  the protocol does, why it is asynchronous, and how the pieces fit together.
- [Kit specification](./docs/kit-spec.md) — invariants, deploy-time
  parameters, and complete role matrix.
- [Configuration guide](./docs/CONFIGURATION.md) — what an operator decides
  before the deploy, during setup and after it, and what each choice changes.
- [Integration quickstart](./docs/INTEGRATION_QUICKSTART.md) — from a fresh
  clone to your own vault on testnet, a contract that reads its share price
  through SEP-40, and the share token's SEP-1 file.
- [Deployment runbook](./docs/DEPLOYMENT_RUNBOOK.md) — deploying to testnet
  and to mainnet, handing a mainnet deployment over to its owner, and keeping
  it running.
- [Testing](./docs/TESTING.md) — which tests cover storage and TTL, auth,
  ledger time, events and calls between contracts.
- [Threat model](./docs/THREAT_MODEL.md) — what can go wrong with the oracle,
  the roles and the redemption paths, what stops it, what is left, and the
  test for each control, with each threat placed under STRIDE.
- [STRIDE threat model](./docs/STRIDE-threat-model.md) — the threat model in
  the format of Stellar's STRIDE template: a data flow diagram, numbered flows,
  issues for each category and their remediations.
- [Security scan](./docs/SECURITY_SCAN.md) — what the self-service security
  tools found in the contracts, how each finding was triaged, and the plan for
  what stays open.
- [Verification summary](./docs/VERIFICATION_SUMMARY.md) — what was verified
  on the final contracts, how, the results, what is not verified, and where
  the remediation report is.
- [Monitoring plan](./docs/MONITORING_PLAN.md) — what an operator watches on
  chain, where each signal comes from, and what to do when it fires.
- [Grant differences](./docs/GRANT_DIFFERENCES.md) — where the built kit
  differs from the SCF grant proposal, what is not built yet, and the limits an
  adopter should know.

## Status

Reference deployment on Stellar mainnet and testnet. Not audited; demonstration only, and takes no outside investor funds.

- The final contract set includes the identity stack: the identity registry,
  claim topics, claim issuer, investor identity and identity verifier
  contracts.
- The deploy creates no multisig account. Its local and testnet deploys give
  each authority one key; on mainnet every role is an address the owner
  supplies. `npm run multisig` sets each authority up as a native Stellar
  multisig account from signer keys you name, and the mainnet deploy refuses
  unless guardian, treasury, attester, compliance and compliance-backup pass
  its policy; governance follows after the hand-over.
- The contracts were reviewed with self-service security tools and a manual
  triage, not an independent audit. See the
  [security scan](./docs/SECURITY_SCAN.md).

## Contracts and onboarding

Each vault deployment runs its own set of contracts:

| Contract | What it does |
| --- | --- |
| `async_vault` | Requests, epochs, pricing, the reserve, claims, the timelock and the wind-down |
| `share_token` | The share: an OpenZeppelin RWA token that checks identity and compliance on every move |
| `nav_oracle` | The attested share price, under on-chain guardrails |
| `compliance` | Rule modules on every share move; a module's refusal never stops a move into the vault or a burn |
| `claim_topics` | The claim topics the fund requires and the issuers it trusts for each |
| `identity_registry` | Links each wallet to the investor's identity contract; investors onboard themselves, and the compliance authority delists and vetoes |
| `identity_verifier` | Answers the share token and the vault: verified, refused, or failed when a contract it reads breaks |
| `claim_issuer` | One per KYC provider, owned by the provider: it allows the provider's signing keys and answers whether a claim is valid |
| `investor_identity` | One per investor, deployed by the registry from one uploaded Wasm: holds the investor's claims |
| `sep40_feed` | Optional SEP-40 price feed for integrators |

An investor onboards with one on-chain transaction, with no backend in between:

1. A KYC provider checks the investor off chain and signs a claim for each
   topic the fund requires. The claim is addressed to the identity the
   registry will deploy for the wallet (`identity_address`).
2. The investor calls `onboard` on the identity registry and pays for it. The
   registry deploys the investor's identity contract, stores the claims and
   links the wallet once the verifier accepts them. Nothing is kept if a claim
   fails.
3. From then on the investor can deposit. To renew a claim, the investor adds
   it to their identity directly.

The investor dApp has no onboarding screen yet; the harness shows the calls in
[`scripts/harness/lib/onboard.ts`](./scripts/harness/lib/onboard.ts).

The compliance authority delists a wallet with `remove_identity`, which also
vetoes it, so it cannot onboard again until the authority calls `lift_veto`.
The kit puts no personal data on chain: a claim says only that a topic holds,
and the registry stores no country. The
[design doc](./docs/strata-product-and-architecture.md#86-identity-and-compliance)
explains the rules, and the
[harness README](./scripts/harness/README.md) how the test deployment signs
claims with a test KYC key.

## Deployed addresses

Testnet only. The deploy script rewrites the table below on every testnet
deploy from `environments.toml` → `[staging.contracts]`, which is the record.
A table that lists no `identity_registry` comes from a deploy made before the
identity contracts: its `identity_verifier` is the old allowlist stub.

<!-- deployed-addresses:start -->
| Contract | Address |
| --- | --- |
| `async_vault` | `CDU64RSNYW4AUNNHNFIRJXP5ZLBBM5F2LEEP2HHE5UTVGH6NAEL7KYS7` |
| `nav_oracle` | `CDFTH63GYL4LI3JVMN3WGKTZRXRIAUHBR5KBDHGPIJZYFGGUSDV4INV3` |
| `share_token` | `CCW4N6DQNDI3XU2PDRYAPW3ALTO5RUHGQPEUH7S3WXRSM3RH4KSLBVEW` |
| `identity_verifier` | `CA6IJ6CCTX5BTSZCX2A2E3GHQZBJ2TO36LA5RWNSQZRVGCWXA2YJWLFA` |
| `identity_registry` | `CBCIN3TNKKZUVYUMVC55F2BSMLAJPVQ3ZOHENX4A6P3HYJYYE7VEQNWX` |
| `claim_topics` | `CBNDKIVELYXEQ6AXY7NW2FIANP5FOT4QNBLXJZLEQLGXKAY67ZF3QEUC` |
| `claim_issuer` | `CCBL72KRFAHNIKPJJCB27ANOPH3RCQ3F23XQLONGE7E5IMAQOVE67BJB` |
| `compliance` | `CAQUZF6YRLPURPPHMNJAHTEZ56BVLOVU255IPCKJYKWDTJIJRU5FV7ZM` |
| `sep40_feed` | `CDPSN5FTVHAPU3WSD2DFEUDDJ5LPX7SFME7JSPXYN3IFPR6DWWD4VGSJ` |
| `asset` | `CCOHKZLQ5EAD2A3RLHYHH7W4K2TNLNELXUVLWZIZALH45WXHH5H3QV7E` |
<!-- deployed-addresses:end -->

### Mainnet (reference deployment)

Reference deployment on Stellar Public (`Public Global Stellar Network ; September 2015`) from commit [`c253604`](https://github.com/BootNodeDev/strata-vault-kit/commit/c253604ecc21e7c2a9cf5c9ce7776c6914cb3f3c), starting at ledger `65824859`. Recorded in [`environments.toml`](./environments.toml) (`[production.contracts]`) and [`deployments/production.json`](./deployments/production.json).

> Demonstration deployment only. The contracts are not audited, the authorities are single accounts rather than multisigs, and the deployment takes no outside investor funds.

| Contract | Address |
| --- | --- |
| `async_vault` | [`CCBQN5EIEX6IHS6HKNIHELTIULSDGLJLHVBQXW7JX6CTKTY2VX7USTB7`](https://stellar.expert/explorer/public/contract/CCBQN5EIEX6IHS6HKNIHELTIULSDGLJLHVBQXW7JX6CTKTY2VX7USTB7) |
| `nav_oracle` | [`CCSZ2H4T2BNZFLPCCCGCG2JV4KPO3SZFLPMDXR4Z7XLSDQVPCTAUDDSF`](https://stellar.expert/explorer/public/contract/CCSZ2H4T2BNZFLPCCCGCG2JV4KPO3SZFLPMDXR4Z7XLSDQVPCTAUDDSF) |
| `share_token` | [`CADLAFSSH3HKO42WVAF24DV6D2WB5UUP6F2XRRCUO45BKWSYBT7NL6VV`](https://stellar.expert/explorer/public/contract/CADLAFSSH3HKO42WVAF24DV6D2WB5UUP6F2XRRCUO45BKWSYBT7NL6VV) |
| `identity_verifier` | [`CBCUWYMOHZOO5P45NZANDNR36PUSRFHYYQT6NX5Z3B4T7VNTQ72PBPX6`](https://stellar.expert/explorer/public/contract/CBCUWYMOHZOO5P45NZANDNR36PUSRFHYYQT6NX5Z3B4T7VNTQ72PBPX6) |
| `identity_registry` | [`CBW24AQCMNHRZ4FYEGYVN3ZEWREWW7HTGL6LP4NKLGBPLJNUBBNWSR7F`](https://stellar.expert/explorer/public/contract/CBW24AQCMNHRZ4FYEGYVN3ZEWREWW7HTGL6LP4NKLGBPLJNUBBNWSR7F) |
| `claim_topics` | [`CBOPAOUJKZDYPHG6GCRWENP5QPBHJHKHMVOMDK6ZF7PY6D2KMRIOYUFP`](https://stellar.expert/explorer/public/contract/CBOPAOUJKZDYPHG6GCRWENP5QPBHJHKHMVOMDK6ZF7PY6D2KMRIOYUFP) |
| `claim_issuer` | [`CA4E7S76BRLR3ZO65SNB25P7TJIAMRUS67ETDDSSOYR7FTRTCKD565T3`](https://stellar.expert/explorer/public/contract/CA4E7S76BRLR3ZO65SNB25P7TJIAMRUS67ETDDSSOYR7FTRTCKD565T3) |
| `compliance` | [`CCYQYBAKV2WUT5YV2FMAEKQ7T622NNLTYZQC6PJNUJYSV7ZK5MEQKDM2`](https://stellar.expert/explorer/public/contract/CCYQYBAKV2WUT5YV2FMAEKQ7T622NNLTYZQC6PJNUJYSV7ZK5MEQKDM2) |
| `sep40_feed` | [`CB7H6PPRFAAJHNNHBCITIB7ZOT7ODZVVKX25NJTRDLPF7SQMSF6O72JS`](https://stellar.expert/explorer/public/contract/CB7H6PPRFAAJHNNHBCITIB7ZOT7ODZVVKX25NJTRDLPF7SQMSF6O72JS) |
| `asset` (Circle `USDC`) | [`CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75`](https://stellar.expert/explorer/public/contract/CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75) |

- **Deposit asset:** Circle `USDC` (`GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN`; issuer flags recorded at deploy: `authRequired: false`, `authRevocable: true`, `authClawbackEnabled: false`, `authImmutable: false`).
- **Uploaded `investor_identity` Wasm SHA-256:** `e75b49b8f804279fd498415c36beb3b6d64a4083aa922bbca5b3e8cddbc757d4` (`7081` bytes).
- **Configured authorities ([`scripts/harness/mainnet.json`](./scripts/harness/mainnet.json)):**
  - `owner`, `leftoverTo`, `compliance-backup`, `kyc-provider`: `GAFSIUY5C5K7TSJO3ECCXXXE7EFQ7AZCHZGBKTDMLHGSP6QROPGVGRCQ`
  - `guardian`, `compliance`: `GDHWV3NP2VHM7UOCZTTDK2FRIM5PHBI3SUUMW7MYRS27ADBQHZVSZ7HA`
  - `manager`, `treasury`, `attester`, `custodian`: `GD3GTVVS5GO3EZXXFZIDJ44XGM75J7DV36PTAMFDDUQ7452XKYSAUNOF`
- **Live dApp:** [strata-vault-kit-app.vercel.app](https://strata-vault-kit-app.vercel.app) ([`/admin`](https://strata-vault-kit-app.vercel.app/admin)), built with `ADDRESSES_ENV=production`.
- **Verification:** all nine deployed contracts were fetched from mainnet via `stellar contract fetch` and matched `deployments/production.json` SHA-256 and byte length 9/9; the pinned container build matched `deployments/production.json` 10/10; and `ADDRESSES_ENV=production npm run build -w app` compiled cleanly against `[production.contracts]`.
- **Lifecycle note:** governance hand-over (`npm run handover -- --network mainnet`) completed (`setup_open: false`, setup keys merged) and `attester` (`GD3GTV...`) posted the initial `attest` ([`b39d52cc…b7ba`](https://stellar.expert/explorer/public/tx/b39d52cc245378ad611bf3755b8ade4d8ddd85653272dd09c54c35a96d01b7ba), `2026-12-09`, `1.00000000000000` at 14 decimals); `async_vault.health()` passed all 16 checks (`feed_valid: true`) during its 3600 s freshness window. Deposits require an active (unexpired) NAV report and KYC onboarding.

## Mainnet flow verification

One full investor cycle against the mainnet reference deployment
(`CCBQN5EIEX6IHS6HKNIHELTIULSDGLJLHVBQXW7JX6CTKTY2VX7USTB7`,
[`deployments/production.json`](./deployments/production.json)), run through
the [live dApp](https://strata-vault-kit-app.vercel.app) on 2026-12-10. The
investor (`GDWF75...`) is an allowlisted wallet made for this run. The manager
and the attester are the operator account (`GD3GTV...`). Both epochs were
priced at `1.00000000000000` after the 120-second notice.

| Step | Account | Entrypoint | Transaction |
| --- | --- | --- | --- |
| Report the share price (1.00) | attester | `attest` | [`b2228bcd…3f3e`](https://stellar.expert/explorer/public/tx/b2228bcdf4dab4375b1cc95d5dac4c176902fca5b3e2ce4b7832c1a5367d3f3e) |
| Subscribe with 5 USDC | investor | `request_deposit` | [`8f70b6df…80ec`](https://stellar.expert/explorer/public/tx/8f70b6df93bc23ccd4b28571839fe73956d76471f3570f3f77c57995ff8880ec) |
| Close epoch 1 | manager | `close_epoch` | [`6e3f6378…b5dc`](https://stellar.expert/explorer/public/tx/6e3f63786ffc9506d165bfe80d55c29cffce131ab1e20a9ae39447d7826eb5dc) |
| Report the price for epoch 1 | attester | `attest` | [`0c6648c4…17b5`](https://stellar.expert/explorer/public/tx/0c6648c4f543f35bcd0e3691da562b76546aa6f7ce746cb0547e24601eb217b5) |
| Price epoch 1 | manager | `fulfill_epoch` | [`e2026080…f4de`](https://stellar.expert/explorer/public/tx/e2026080ddfb269579c889ecf934cb48b8c6d56290704ee2d6d7666193bdf4de) |
| Claim 5 shares | investor | `claim_deposit` | [`b5bf4c72…f0cb`](https://stellar.expert/explorer/public/tx/b5bf4c72a883423ad3a1b553c052ad5f5e3f045b3700b307674f294d1b32f0cb) |
| Ask to redeem 5 shares | investor | `request_redeem` | [`09e95bd1…d072`](https://stellar.expert/explorer/public/tx/09e95bd1a80632b265895c77ca00bb819ac40906497eb43d943652845339d072) |
| Close epoch 2 | manager | `close_epoch` | [`e141e060…565f`](https://stellar.expert/explorer/public/tx/e141e06000a017395bdbcdb497006fc2690b49a7a505d199133abebb3813565f) |
| Report the price for epoch 2 | attester | `attest` | [`a32c6a54…5987`](https://stellar.expert/explorer/public/tx/a32c6a5462754fe2fd29dd9e0fff7ee32d1d160a708564584306e8c3a4225987) |
| Price epoch 2 | manager | `fulfill_epoch` | [`050ea9ee…c145`](https://stellar.expert/explorer/public/tx/050ea9ee60c25d275431b8e8314c32b82f654edabe504bd0cd5eac58c900c145) |
| Withdraw 5 USDC | investor | `claim_redeem` | [`6e4ac8b5…8660`](https://stellar.expert/explorer/public/tx/6e4ac8b55e579327d80ce4c83390233f7e0fb94cc42dd247febb506e9b6c8660) |

After the last step `liquid_reserve()` is 0 and the 5 USDC is back in the
investor's wallet.

This run is the standard cycle. The cancelled request, the short reserve and
the pause and compliance controls are recorded on testnet, under
[Redemption queue](#redemption-queue) and [Admin panel](#admin-panel).

## Testnet flow verification

One testnet transaction per investor-facing flow against the current testnet deployment (`CDU64RSNYW4AUNNHNFIRJXP5ZLBBM5F2LEEP2HHE5UTVGH6NAEL7KYS7`, [`deployments/staging.json`](./deployments/staging.json)), executed on 2026-11-30 by `holder-2` (`GD3UY5...`). The production Vercel deployment at [strata-vault-kit-app.vercel.app](https://strata-vault-kit-app.vercel.app) now points to Mainnet, while Vercel Preview builds serve `staging` on testnet.

| Flow | Entrypoint | Transaction |
| --- | --- | --- |
| Connect wallet | — | n/a — no on-chain transaction |
| Deposit (subscribe) | `request_deposit` | [`3e8bddd2…3671`](https://stellar.expert/explorer/testnet/tx/3e8bddd222280913abd2a756ba7f4785731317878b61860a1f628fb1b4e13671) |
| Claim shares | `claim_deposit` | [`46d7155e…0db3`](https://stellar.expert/explorer/testnet/tx/46d7155e987a37dd7e7faba0929e9935f01a17a3805cd404e78b9b04e42e0db3) |
| Redeem (request) | `request_redeem` | [`ea18d823…89bc`](https://stellar.expert/explorer/testnet/tx/ea18d823c78a155e531b6073bc0133cd273872d146dd6880b30f3e0a8f5189bc) |
| Withdraw (claim cash) | `claim_redeem` | [`e28d28a1…0fde`](https://stellar.expert/explorer/testnet/tx/e28d28a1330a008b0cb021b33b0074ae9ada76d025b1f33ce0b97d19d1940fde) |

## Multisig setup verification

One run of `npm run multisig` on testnet on 2026-12-16, on branch
`feat/538-multisig-authorities` at `f1a8182`. Four authorities started as single-key accounts and two as
`"create"`; the funder (`GB53SR...`, from `MULTISIG_FUNDER_SECRET`) paid for
both new accounts. `roles.json` is the `--config` roles file and `multisig.json`
the setup file. Each account has three signers of weight 1 and master weight 0
afterwards.

```sh
npm run multisig -w scripts/harness -- verify --network testnet --config roles.json
npm run multisig -w scripts/harness -- apply --network testnet --config roles.json --file multisig.json
read -rs MULTISIG_FUNDER_SECRET && export MULTISIG_FUNDER_SECRET   # plus one MULTISIG_SECRET_<AUTHORITY> per existing account
npm run multisig -w scripts/harness -- apply --network testnet --config roles.json --file multisig.json --send
# replace "create" in multisig.json with the two written addresses
npm run multisig -w scripts/harness -- verify --network testnet --config roles.json
npm run multisig -w scripts/harness -- apply --network testnet --config roles.json --file multisig.json
```

Trimmed output, in the same order. The dry run ran without the funder
variable, so it says the faucet would fund the two new accounts; the `--send`
ran with it. Written file paths are shortened to `roles.json`.

```text
verify fails:
  governance: not a multisig: only the master key signs
  guardian: is not an account that exists on testnet
  treasury: not a multisig: only the master key signs
  attester: not a multisig: only the master key signs
  compliance: not a multisig: only the master key signs
  compliance-backup: is not an account that exists on testnet
exit=1

treasury GCM7UWTCE6LEPBKSV5CTC6UU4MIDVQSRQHBPJHRRXT7N7BWC4MZWO4TK
  before: thresholds: low 0, medium 0, high 0; master key weight 1
  after:  thresholds: low 2, medium 2, high 2; master key weight 0
  after:  signer GBWJFSKJOA6FI6UUVAMNSHHTO4RCIK7FZ2TQPZUK6T2BPTHDJIYFUDSO weight 1
  after:  signer GBYADTLISLRHS55VORI5RTY2WDIFSGJCHQRP3MN7OOIXRBC3NWFZCTTE weight 1
  after:  signer GBCN2IBTPTY2UYX7IGGBCDNNYM5EVWP5RWP5EHXEBSEUFYXY6IA3YK3L weight 1
  needs 1.5000000 XLM more reserve, plus the fee
…
dry run: nothing was sent; add --send to apply

governance: sent 5b3850ed5ed6485351b44b54fc3ee485c3ad0a0d44c59c4a0e1d7e71bc97ad2b
guardian: creating GBQ3ZLZEQH3Z5ZRSKTIYY2VLPDB7XW6FDBVCIE7D5P6PZJQSA2XESVNM
guardian: sent 7dc11987fb97695dfb2570619e2bba000816b8550e73d73ee40b7622b873a558
guardian: wrote GBQ3ZLZEQH3Z5ZRSKTIYY2VLPDB7XW6FDBVCIE7D5P6PZJQSA2XESVNM to roles.json
treasury: sent 633bf846498766a6e989fbc9a64498c259485e0c3290c83069b382552424d4d5
attester: sent b78501988c7e4512b3b3c6cb82d90b8c2fec5b6470dcd955353fecaf2cc2533e
compliance: sent a3fc1915aa64a337c0bc43458df3a756b23222f8d06093d891e7ef93dba278cd
compliance-backup: creating GBEZDBZZVSI7Q7Y7JM5DZ2RHO3EIJDERKTSQ7FG7BT2DSVXRUEMP2DFH
compliance-backup: sent eb64d9c9adb0fc4ad7ba80e2ccb4f5ce080d268649c25085c348a77250a66801
compliance-backup: wrote GBEZDBZZVSI7Q7Y7JM5DZ2RHO3EIJDERKTSQ7FG7BT2DSVXRUEMP2DFH to roles.json
verify passes for the accounts changed

verify passes
exit=0

governance: nothing to send
…
compliance-backup: nothing to send
dry run: nothing was sent; add --send to apply
```

| Authority | Account | Before | Thresholds (low/medium/high) | Transaction |
| --- | --- | --- | --- | --- |
| governance | [`GABXNN...`](https://stellar.expert/explorer/testnet/account/GABXNNDL2B4CLJBVTUOF6YD24QW4WRB4ACJRTFFSNR6KQIJNTPFB4DOQ) | existing | 2/2/2 | [`5b3850ed…ad2b`](https://stellar.expert/explorer/testnet/tx/5b3850ed5ed6485351b44b54fc3ee485c3ad0a0d44c59c4a0e1d7e71bc97ad2b) |
| guardian | [`GBQ3ZL...`](https://stellar.expert/explorer/testnet/account/GBQ3ZLZEQH3Z5ZRSKTIYY2VLPDB7XW6FDBVCIE7D5P6PZJQSA2XESVNM) | created | 1/1/2 | [`7dc11987…a558`](https://stellar.expert/explorer/testnet/tx/7dc11987fb97695dfb2570619e2bba000816b8550e73d73ee40b7622b873a558) |
| treasury | [`GCM7UW...`](https://stellar.expert/explorer/testnet/account/GCM7UWTCE6LEPBKSV5CTC6UU4MIDVQSRQHBPJHRRXT7N7BWC4MZWO4TK) | existing | 2/2/2 | [`633bf846…d4d5`](https://stellar.expert/explorer/testnet/tx/633bf846498766a6e989fbc9a64498c259485e0c3290c83069b382552424d4d5) |
| attester | [`GDVNIF...`](https://stellar.expert/explorer/testnet/account/GDVNIFJEJDHT7RKHKFDWZALCH7JPPVRM5DRZ3LVYAEM6JEXJ4JAPNFZZ) | existing | 2/2/2 | [`b7850198…533e`](https://stellar.expert/explorer/testnet/tx/b78501988c7e4512b3b3c6cb82d90b8c2fec5b6470dcd955353fecaf2cc2533e) |
| compliance | [`GA22YX...`](https://stellar.expert/explorer/testnet/account/GA22YXLLHWFVJYILG4J2VOJCEN2XKPQBT5TIGMDXYE4AQ7JEGNZOH2GF) | existing | 2/2/2 | [`a3fc1915…78cd`](https://stellar.expert/explorer/testnet/tx/a3fc1915aa64a337c0bc43458df3a756b23222f8d06093d891e7ef93dba278cd) |
| compliance-backup | [`GBEZDB...`](https://stellar.expert/explorer/testnet/account/GBEZDBZZVSI7Q7Y7JM5DZ2RHO3EIJDERKTSQ7FG7BT2DSVXRUEMP2DFH) | created | 2/2/2 | [`eb64d9c9…6801`](https://stellar.expert/explorer/testnet/tx/eb64d9c9adb0fc4ad7ba80e2ccb4f5ce080d268649c25085c348a77250a66801) |

The guardian transaction
[`7dc11987…a558`](https://stellar.expert/explorer/testnet/tx/7dc11987fb97695dfb2570619e2bba000816b8550e73d73ee40b7622b873a558)
is one transaction signed by the funder
[`GB53SR...`](https://stellar.expert/explorer/testnet/account/GB53SRXAKKYVCONXRJ7YQR3UEI57W7BIRQHZ4LFGFHYGT6GJL5SVEXOO):
`createAccount` with 3.5 XLM plus four `setOptions`, leaving master weight 0
and thresholds 1/1/2 (checked on Horizon). That a 2-of-3 account passes
`require_auth` with two signatures and fails with one is shown by
`HARNESS_NETWORK=testnet npm run test:multisig -w scripts/harness`
([`multisig-auth.test.ts`](./scripts/harness/multisig-auth.test.ts)).

## Redemption queue

The notice-period queue on testnet, against the contract IDs above, run by the
harness scenario [`redemption-queue.test.ts`](./scripts/harness/redemption-queue.test.ts)
on 2026-12-01. Those contracts are the record of that run, not a place to
repeat it: each run redeems shares from holder-2 that the seed does not
replace. To repeat it on a deployment of your own (the
[integration quickstart](./docs/INTEGRATION_QUICKSTART.md) deploys one), seed
it once, then run the scenario:

```sh
HARNESS_NETWORK=testnet npm run seed                            # once, on a new deployment
HARNESS_NETWORK=testnet npm run test:queue -w scripts/harness   # prints `tx <label> <hash>`
```

The treasury deploys the free reserve first, so the redemption that follows is
larger than the cash left in the vault. All steps are in epoch 5.

| Step | Account | Entrypoint | Transaction |
| --- | --- | --- | --- |
| Deploy the free reserve to the custodian (5,500 USDC) | treasury | `deploy_to_custodian` | [`7781d498…26d0`](https://stellar.expert/explorer/testnet/tx/7781d4983c3a0114f7b3d7023d8f09a588688a505c67bc42806886816c3c26d0) |
| Request a redemption (10 shares) | holder-2 | `request_redeem` | [`45c2b1b8…f8c4`](https://stellar.expert/explorer/testnet/tx/45c2b1b8d5f368d06ffae44614049cde14639f2a0071cbf49480e99f2f0cf8c4) |
| Cancel it before the epoch closes | holder-2 | `cancel_redeem` | [`5e0dcba4…0481`](https://stellar.expert/explorer/testnet/tx/5e0dcba4f58c7eb3ff9a3493af517be03bb37bde9cd75d78104d136d4cf20481) |
| Request again (1,001 shares) | holder-2 | `request_redeem` | [`9403013b…c936`](https://stellar.expert/explorer/testnet/tx/9403013b2185a9a17b800ce08f6cc99093453b8456df9ce149913cefabacc936) |
| Seal the epoch | manager | `close_epoch` | [`9f0e2f57…bc10`](https://stellar.expert/explorer/testnet/tx/9f0e2f57ca591741a7b18c5b595aba17b46f1a97403ec9053a287a22b965bc10) |
| Attest the NAV | attester | `attest` | [`d297b5d3…3619`](https://stellar.expert/explorer/testnet/tx/d297b5d35d4f7287596dba8d88ef597530cecf53717726101fbdb4cb5a6f3619) |
| Price the epoch | any account | `fulfill_epoch` | [`f554454b…9394`](https://stellar.expert/explorer/testnet/tx/f554454b36bcc40b43a8655a12544a9d73b20a55c614a97784099a9cf5659394) |
| Return the capital | custodian | `fund` | [`7895d36c…314c`](https://stellar.expert/explorer/testnet/tx/7895d36ce5cb68955f4d1c0c143b4459ca5060298bef7d01c1ada03f9895314c) |
| Claim the cash (1,001 USDC) | holder-2 | `claim_redeem` | [`2dec27ea…bec0`](https://stellar.expert/explorer/testnet/tx/2dec27ea9f760d2a667ff8d7e16950a3a15e0c156c738a21ee08b4ce3458bec0) |

Once the epoch is priced the vault owes 1,001 USDC more against 1,000 USDC of
liquid reserve, so `uncovered()` is above zero. The claim at that point is
refused with `ClaimNotCovered`. It fails at simulation and leaves no
transaction, so the evidence of the short reserve is the pricing transaction
before it and the `fund` that clears it.

## SEP-40 price feed

The feed answers a vault's share price through SEP-40, the Stellar price-feed
interface, so a third-party contract can read it without depending on any kit
crate; the design document explains how it is built
([Valuation and accounting](./docs/strata-product-and-architecture.md#85-valuation-and-accounting)).
The harness repeats the scenario with the team's keys: it deploys a new
consumer and, when the NAV is stale, first attests a fresh one on the oracle:

```sh
HARNESS_NETWORK=testnet npm run test:sep40 -w scripts/harness
```

| Step | Contract | Transaction |
| --- | --- | --- |
| Deploy the consumer | `sep40_consumer` `CBAJIHMI3E565H5C2V74JLYGQ6PUAT342P6XAE27VCXONQQVQNUG63U2` | [`775e73fa…6d8e`](https://stellar.expert/explorer/testnet/tx/775e73faba9a17f9c107beba6496abcc24ad6c3f76f108eb13d5406142556d8e) |
| Attest a fresh NAV | `nav_oracle` | [`63a5e7d6…81ad`](https://stellar.expert/explorer/testnet/tx/63a5e7d6520805031230c835756e0c072028aa4c03acaf7067508d86892681ad) |
| Call `record_price` against the feed | `sep40_consumer` | [`9f963059…a541`](https://stellar.expert/explorer/testnet/tx/9f9630595cfd306c174756b93e15266f952b43da5ebe53622afa6ead4566a541) |

The call recorded a price of 2.00000000000000 (200000000000000 at 14
decimals) on 2026-12-01.

On **Mainnet** (`production`), `sep40_consumer`
(`target/reproducible/sep40_consumer.wasm`, SHA-256
`4e1aba42aa75f015870b231f413450da6b64e142a1cf274eb803530cd7384d69`) read the
mainnet `sep40_feed`
(`CB7H6PPRFAAJHNNHBCITIB7ZOT7ODZVVKX25NJTRDLPF7SQMSF6O72JS`) on 2026-12-09 and
emitted `price_recorded` with `1.00000000000000` (`100000000000000` at 14
decimals, resolution `3600`, timestamp `1796832171`):

| Step | Contract | Transaction |
| --- | --- | --- |
| Upload consumer Wasm | `4e1aba42…d469` | [`fee94d20…f7ec`](https://stellar.expert/explorer/public/tx/fee94d2004085f2aae663e2bdef12b420a57cf914f9a8eaabffa3515a988f7ec) |
| Deploy the consumer | `sep40_consumer` `CBNYSJKSMTCDXLA36C3C7JAFWNOFTAW4DJDNKJXWRAPTBCZRIND2QXXQ` | [`7c222394…b616`](https://stellar.expert/explorer/public/tx/7c222394b0e6aab9af8123457e7f678a848c43b3423bc4ec32293fe3c4b9b616) |
| Attest initial NAV | `nav_oracle` | [`b39d52cc…b7ba`](https://stellar.expert/explorer/public/tx/b39d52cc245378ad611bf3755b8ade4d8ddd85653272dd09c54c35a96d01b7ba) |
| Call `record_price` against the feed | `sep40_consumer` | [`bc0f07bc…617e`](https://stellar.expert/explorer/public/tx/bc0f07bcdb5f1d3dbe1991c288b7de8bd6813e773989ac8fbbbc8344a33a617e) |

A contract deployed outside the Strata team also read the mainnet feed. On
2026-12-14 Roberson C. Dresch of The Aha Company deployed his own
`defindex-oracle-reader`
(`CBIQY2JZ336276M5UARLTWROC2UGIVAMCZW23KRLY2HMN7W2GDEUSTR2`) from his own
account and read a share price of 1.05. Addresses and transactions are in
[External mainnet consumer](./docs/evidence/external-mainnet-consumer/README.md).

## Vault figures

The [live dApp](https://strata-vault-kit-app.vercel.app) shows Withdrawable and
Committed in the strip at the top of the vault page, and Economic supply under
"About this vault". Each one reads a view on `async_vault`.

| Figure | What it is | View |
| --- | --- | --- |
| Withdrawable | The cash the vault holds now, less deposits that can still be cancelled. Priced redemptions are paid from it. | `liquid_reserve()` |
| Committed | The cash owed to priced redemptions that are not claimed yet. When it is more than Withdrawable, the gap shows as Uncovered. | `committed()` |
| Economic supply | The shares held outside the vault, plus the shares priced for deposits and not claimed yet. | `total_economic_supply()` |

## Oracle tests

These tests show the oracle's price controls and how it keeps its storage
alive (TTL). Run them with `cargo test -p nav-oracle`.

| What the tests show | File | Tests |
| --- | --- | --- |
| Band: a price below the minimum or above the maximum answer is refused | [`contracts/nav-oracle/src/test/oracle.rs`](./contracts/nav-oracle/src/test/oracle.rs), [`contracts/nav-oracle/src/test/guards.rs`](./contracts/nav-oracle/src/test/guards.rs) | `attest_rejects_out_of_band`, `nav_in_band_refuses_a_value_outside_the_band` |
| Deviation cap: one report cannot move the price past the upward or downward cap | [`contracts/nav-oracle/src/test/oracle.rs`](./contracts/nav-oracle/src/test/oracle.rs), [`contracts/nav-oracle/src/test/guards.rs`](./contracts/nav-oracle/src/test/guards.rs) | `attest_enforces_cooldown_and_deviation`, `a_configured_downside_still_bounds_a_fall`, `a_full_downside_cap_still_bounds_a_rise`, `within_deviation_refuses_a_move_past_either_cap` |
| Cooldown: a report inside the cooldown after the last one is refused | [`contracts/nav-oracle/src/test/oracle.rs`](./contracts/nav-oracle/src/test/oracle.rs), [`contracts/nav-oracle/src/test/guards.rs`](./contracts/nav-oracle/src/test/guards.rs) | `attest_enforces_cooldown_and_deviation`, `two_reports_in_one_ledger_are_refused_at_the_shortest_cooldown`, `cooldown_elapsed_refuses_a_report_inside_the_cooldown` |
| Freshness: a report never outlives the freshness window, a report that is already expired is refused, and once a price expires the oracle reports it stale and the vault refuses to price an epoch with it | [`contracts/nav-oracle/src/test/oracle.rs`](./contracts/nav-oracle/src/test/oracle.rs), [`contracts/nav-oracle/src/test/guards.rs`](./contracts/nav-oracle/src/test/guards.rs), [`contracts/async-vault/src/test/oracle_pricing.rs`](./contracts/async-vault/src/test/oracle_pricing.rs) | `heartbeat_expiry_makes_it_stale`, `a_reporter_expiry_past_the_window_is_cut_to_the_window`, `expires_in_future_refuses_a_report_born_stale`, `fulfill_is_rejected_once_the_feed_goes_stale` |
| TTL: the latest valuation keeps a full TTL while it is read | [`contracts/nav-oracle/src/test/oracle.rs`](./contracts/nav-oracle/src/test/oracle.rs) | `the_latest_valuation_keeps_a_full_ttl_while_it_is_read` |
| TTL: setup, grant, hand-over and change calls extend the instance, and every role grant writes the role with its full TTL | [`contracts/nav-oracle/src/test/governance.rs`](./contracts/nav-oracle/src/test/governance.rs) | `setup_grants_hand_overs_and_changes_restore_the_instance_ttl`, `the_constructor_writes_each_role_with_the_full_ttl`, `a_grant_during_setup_writes_the_role_with_the_full_ttl`, `a_grant_through_the_timelock_writes_the_role_with_the_full_ttl` |

The vault's test runs with `cargo test -p async-vault
fulfill_is_rejected_once_the_feed_goes_stale`. [Testing](./docs/TESTING.md)
lists the TTL tests for every contract.

## Asset metadata (SEP-1)

[`stellar.toml`](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0001.md)
is the file explorers check to show who issues the share token and
to link its latest attestation. `npm run sep1 -w scripts/harness` generates
one from a deployment: it reads the share token's name, symbol and decimals,
the network, and the oracle's latest `proof_uri`, and writes
`scripts/harness/stellar.<network>.toml`, replacing the whole file. It needs
the deployment record `scripts/harness/deployed.<network>.json` and the keys
file `.env.keys.<network>` that `connect()` checks, even though the command
only reads from the chain. A field it cannot fill — no report yet, or a
`symbol()`/`name()` past the SEP-1 length limit — stays a placeholder and is
printed as `missing <field>: <reason>` so nothing silently goes out wrong.

```sh
HARNESS_NETWORK=testnet npm run sep1 -w scripts/harness
```

The fields an operator sets by hand (organization details, the share
description and image, the anchor asset, and redemption instructions) come
from a JSON file passed as `SEP1_OPERATOR`, so regenerating after a new
attestation never means re-typing them. The same file may also set `code`,
`name` and `status`; they replace the values read from the chain and the kit's
`test`/`live` default:

```json
{
  "ORG_NAME": "Acme Capital",
  "ORG_URL": "https://acme.example",
  "ORG_LOGO": "https://acme.example/logo.png",
  "ORG_DESCRIPTION": "Acme Capital issues the Acme Treasury Vault share",
  "ORG_OFFICIAL_EMAIL": "official@acme.example",
  "ORG_SUPPORT_EMAIL": "support@acme.example",
  "desc": "Share of the Acme Treasury Vault",
  "image": "https://acme.example/share.png",
  "domain": "acme.example",
  "ASSET_LIST_URL": "https://acme.example/assetlist.json",
  "anchor_asset_type": "other",
  "anchor_asset": "ACME-RWA",
  "redemption_instructions": "Redeem through the vault's dApp"
}
```

```sh
SEP1_OPERATOR=./operator.json HARNESS_NETWORK=testnet npm run sep1 -w scripts/harness
```

Publish the result at `https://DOMAIN/.well-known/stellar.toml`, where
`DOMAIN` matches `ORG_URL`, with `Access-Control-Allow-Origin: *` and,
recommended, a `text/plain` content type. The file must stay under 100 KB.
Regenerate and republish it after each attestation, so
`attestation_of_reserve` keeps pointing at the latest proof. A domain that
already serves a `stellar.toml` for other currencies must merge the share
token's `[[CURRENCIES]]` entry into it rather than publish the generated file
as is.

`npm run sep1` also writes `scripts/harness/assetlist.<network>.json`, next to
the `stellar.toml`, and git ignores both. It is a
[SEP-42](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0042.md)
asset list with one entry for the share token, and `stellar.toml` links to it
under `ASSET_LISTS`. Set these fields in the operator file:

- `ASSET_LIST_URL`: the https URL where you will host the list.
- `domain`: the bare host that goes in the entry, for example `acme.example`.
- `ORG_NAME`: becomes the entry's `org` and the list's `provider`. SEP-42 is
  stricter than SEP-1: `ORG_NAME` and the token name need 5 to 30 plain ASCII
  characters.
- `image`: becomes the entry's `icon`.
- `code` and `name`, when set, replace the token's `symbol()` and `name()` in
  the entry too, as they do in `stellar.toml`. Set `code` when `symbol()` is not
  1 to 12 letters or digits, which SEP-42 requires.

Host the list over HTTPS, on the domain that serves `stellar.toml` or a
subdomain of it. Serve it with `Content-Type: application/json` and
`Access-Control-Allow-Origin: *`. The `version` follows the entry: the command
raises it when the entry changes, so nobody edits it by hand. It reads the
previous version from the local `assetlist.<network>.json` and starts at `1.0`
when that file is missing. If a list is already hosted, save it at that path
before you run the command. An invalid list is not written, and the command prints
what is missing.

[`docs/sep1/stellar.template.toml`](./docs/sep1/stellar.template.toml) is the
template with every field open; [`docs/sep1/stellar.testnet.toml`](./docs/sep1/stellar.testnet.toml)
is an example generated from the team's testnet deployment, with the operator
fields still placeholders.

### Showing the share token in wallets

Publishing the file is not enough. Under SEP-1, a wallet finds the file through
an account's `home_domain`, and the share token is a contract, which has none.
No standard links a contract to a domain yet, so wallets and explorers use
other sources. As of November 2026:

- Varial (formerly Freighter) reads `name()`, `symbol()` and `decimals()` from
  the contract, and takes the icon and the "Verified" label only from
  [SEP-42](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0042.md)
  asset lists. A token on none of the user's lists shows as "Unverified", with
  no icon. The
  [default mainnet lists](https://github.com/stellar/freighter/blob/master/%40shared/constants/soroban/asset-list.ts)
  are StellarExpert's Top 50, which StellarExpert picks itself, the
  [Soroswap token list](https://github.com/soroswap/token-list), which takes
  pull requests, and LOBSTR's curated list, part of its
  [listing program](https://lobstr.freshdesk.com/support/solutions/articles/151000169329-boost-visibility-of-your-assets-on-lobstr).
- The operator can publish its own asset list. `npm run sep1` writes it, as
  described above. Holders add its URL in the Varial browser extension's asset
  list settings; the mobile app has no such setting. On testnet this is the only route the operator controls:
  Varial's one default list there is StellarExpert's testnet Top 50.
- [StellarExpert](https://stellar.expert) shows this file's organization and
  currency details on the token's page once it knows the contract's domain. For
  contracts it takes the domain from a
  [list its maintainer keeps by hand](https://github.com/stellar-expert/toml-domain-mapping),
  mainnet only, so ask the maintainer to add the share token.

These do not help yet: a `home_domain` on the deployer or admin account (no
wallet follows it from the token), a contract meta entry (it belongs to the
Wasm, so every deployment shares it), and a `home_domain()` getter on the
contract (only [proposed](https://github.com/orgs/stellar/discussions/1966)).

## Admin panel

The operations console is at
[strata-vault-kit-app.vercel.app/admin](https://strata-vault-kit-app.vercel.app/admin)
(serving the Mainnet reference deployment; Vercel Preview builds serve
`staging` on testnet). The transactions below ran against the current
`[staging.contracts]` testnet deployment under
[Deployed addresses](#deployed-addresses):

| Contract | Address |
| --- | --- |
| `async_vault` | `CDU64RSNYW4AUNNHNFIRJXP5ZLBBM5F2LEEP2HHE5UTVGH6NAEL7KYS7` |
| `nav_oracle` | `CDFTH63GYL4LI3JVMN3WGKTZRXRIAUHBR5KBDHGPIJZYFGGUSDV4INV3` |
| `share_token` | `CCW4N6DQNDI3XU2PDRYAPW3ALTO5RUHGQPEUH7S3WXRSM3RH4KSLBVEW` |
| `identity_registry` | `CBCIN3TNKKZUVYUMVC55F2BSMLAJPVQ3ZOHENX4A6P3HYJYYE7VEQNWX` |
| `identity_verifier` | `CA6IJ6CCTX5BTSZCX2A2E3GHQZBJ2TO36LA5RWNSQZRVGCWXA2YJWLFA` |
| `compliance` | `CAQUZF6YRLPURPPHMNJAHTEZ56BVLOVU255IPCKJYKWDTJIJRU5FV7ZM` |

One testnet transaction per privileged operation against those contracts,
signed by the account that holds each authority (2026-11-30, 2026-12-01, and
2026-12-07; paused states were immediately restored and the temporary test
account and legal transfer balance were reverted). Every authority account has
a single signer (weight 1) and the default thresholds, so each single-authority
call carries one signature while `legal_transfer` is co-signed by Compliance
and Governance. `npm run multisig` turns each authority into a native Stellar
multisig account; see
[Multisig setup verification](#multisig-setup-verification).

| Authority | Account | Signers | Threshold |
| --- | --- | --- | --- |
| Governance | `GAM3QHYPTTVFOHS2JPCRXL2X2JSH44P4NKKSPR75G47LOOXVR7OGX5AP` | 1 | 1 |
| Manager | `GBFFWDAHPSD7H4BQQCC6FMPKW5S6KZL25WCYJRRNGXS7IB7X75N3VXR4` | 1 | 1 |
| Treasury | `GA6UJXW73VJVKLU3ACZPZLPAVH5UTIIGIFGVOKQTF52AIPFXRTQ7U6CN` | 1 | 1 |
| Guardian | `GDKSNPH4PBAYAHMBLWMESCS2AWRUGCXB3Z3AQKG5TKQF7A3GAROWZPPX` | 1 | 1 |
| Attester | `GD4RCWJADWPH5UMT4QJ2GSVSTS4PNQ3L36OW2HEDRCNRWKZPFQV2NGHI` | 1 | 1 |
| Compliance | `GBYDLIMNUC5RTDMQHZKIRHL5ALCF3PLJAPCMHOHEJ2C6GPUBCW3GSM4A` | 1 | 1 |

| Authority | Operation | Entrypoint | Transaction |
| --- | --- | --- | --- |
| Manager | Close an epoch | `close_epoch` | [`9f0e2f57…bc10`](https://stellar.expert/explorer/testnet/tx/9f0e2f57ca591741a7b18c5b595aba17b46f1a97403ec9053a287a22b965bc10) |
| Attester | Attest the NAV | `attest` | [`d297b5d3…3619`](https://stellar.expert/explorer/testnet/tx/d297b5d35d4f7287596dba8d88ef597530cecf53717726101fbdb4cb5a6f3619) |
| Treasury | Deploy to the custodian | `deploy_to_custodian` | [`7781d498…26d0`](https://stellar.expert/explorer/testnet/tx/7781d4983c3a0114f7b8d7023d8f09a588688a505c67bc42806886816c3c26d0) |
| Guardian | Pause the vault | `pause` | [`3e0b6eb4…38e2`](https://stellar.expert/explorer/testnet/tx/3e0b6eb490cf59f58db869253f3c64d484d81cd1d6cb3c06ba63d05b79ed38e2) |
| Guardian | Pause the NAV | `pause_nav` | [`5324e680…3bbb`](https://stellar.expert/explorer/testnet/tx/5324e6802ea8509126dabe5e7f5d2de67bcf8fff6b8c586d1adb8a83012c3bbb) |
| Governance | Unpause the vault | `unpause` | [`79747f3d…a8bc`](https://stellar.expert/explorer/testnet/tx/79747f3d2ff72eae5fef4e68948c88ca15521938474f884ff124fa1a5e82a8bc) |
| Governance | Resume the NAV | `set_nav_paused` with `false` | [`a21dde6b…045b`](https://stellar.expert/explorer/testnet/tx/a21dde6b2ffc1e289959d4b0bef08edc60a861b2fc777a95a24c8569ae1c045b) |
| Governance | Pause the share token | `pause` | [`588ef22b…197c`](https://stellar.expert/explorer/testnet/tx/588ef22bd5c21e8df693826018842a280f644bf7bef324b5639a0d7249be197c) |
| Governance | Unpause the share token | `unpause` | [`a36c0fd4…50ac`](https://stellar.expert/explorer/testnet/tx/a36c0fd4518ff38b94c161edc7dafaf6dc483bc87b395dc6abb011ea194f50ac) |
| Compliance | Freeze an address | `set_address_frozen` with `true` | [`9134eec6…daf5`](https://stellar.expert/explorer/testnet/tx/9134eec678aea95c112afa1559bdf308507db359db37f1c827192f7501a8daf5) |
| Compliance | Unfreeze an address | `set_address_frozen` with `false` | [`e16d51f8…f442`](https://stellar.expert/explorer/testnet/tx/e16d51f89189e5d11f5b7e00357a4aa1566968e6a37d245ac41835e7224ef442) |
| Compliance | Remove and veto an investor | `remove_identity` | [`74086645…c325`](https://stellar.expert/explorer/testnet/tx/7408664529e63ae37fe91a98e9837499989ad8d72f8327727593e1292618c325) |
| Compliance | Lift a veto | `lift_veto` | [`fdcdb4b0…c419`](https://stellar.expert/explorer/testnet/tx/fdcdb4b0a8b413ffa0dfe4ab75639db8281c5e04eea7fe748e4a99d9f5f0c419) |
| Compliance + Governance | Legal transfer (1 share, restored) | `legal_transfer` | [`8d574c68…efc6`](https://stellar.expert/explorer/testnet/tx/8d574c682ec0444a567f286ee996186447937e6ff0de7f2beb9cda11606cefc6) |

Not recorded:

- **A timelocked change, proposed and applied** (`propose_change`,
  `apply_change`): the vault's upgrade delay is seven days, its minimum, longer
  than this verification.
- **A wind-down proposal** (`propose_wind_down`): activation cannot be undone on
  a live reference deployment.

The share token is paused by governance, not the guardian: the guardian holds no
role on the token.

## Demo deployment

The Tranche 1 demo video was recorded on testnet against the team's E2E
testing deployment, deployed from `main` at `45e0e23` on 2026-10-20 (ledger
5299871). It is a separate instance from the one listed under
[Deployed addresses](#deployed-addresses). No contract source has changed on
`main` since `45e0e23`, so its contract code is the same as `main`.

| Contract | Address |
| --- | --- |
| `async_vault` | `CAGHFSATIJHNDXQA577APGG6GF2L7Q7KP6H2IUXVW6IT3CJ2OBE3QCEB` |
| `nav_oracle` | `CDDRBLB3GHZGKHGFATZBKFSXC6XRVFLHNPVWHTIE67FVNDYHU2RRRNRO` |
| `share_token` | `CCB23VF4CSI7QNWNDOAAAVOKOLWO5EEQFZIODWEXHS6OB3MMHGFZ3VA6` |
| `identity_verifier` | `CDMV7DGGLGIWDWI4ERIBZ5YS2FZA3QVZPVUWCAWR5VBLVJMLFYCW6DML` |
| `compliance` | `CCCA6XDCXBZWWTIDYGLTL5GEHROCZTGYAIRAFA2KBO2JAWOJFU3TMZCB` |
| `asset` | `CAU7LDCUCLAWSJZS72B7VIPIE7FSN3T63D7MZMSSXTNLKYDYECVGH522` |

Test USDC: code `USDC`, issuer
`GCUYFZRTNQ6WIIN5XBEYWVENKNVCBPK5BRXK4PDBCOGCYA4BZIRGMVIN`.

## Development

Two ways to get a working toolchain.

### With Nix (recommended)

```sh
nix develop              # pinned Rust + stellar-cli + wabt/twiggy/tlaplus + prek
stellar contract build   # build the contract wasms (not `cargo build` — soroban-sdk spec shaking)
cargo test               # run the workspace unit tests
```

With `direnv` + `nix-direnv`, `echo 'use flake' > .envrc && direnv allow` loads
the shell — and your editor's language server — automatically.

### Without Nix

```sh
rustup show                                # installs the toolchain pinned in rust-toolchain.toml
rustup target add wasm32v1-none            # Soroban's wasm target
cargo install --locked stellar-cli@27.0.0
stellar contract build && cargo test
```

Formatting and secret-scanning run on commit via a `prek` hook — see
`.pre-commit-config.yaml` and run `prek install` once. CI also scans the
commits of pull requests and pushes with the same gitleaks version.

### Console and script tests

The tests and the type check for `app/`, `app-lib/` and `scripts/` run against
the TypeScript clients generated from the contracts. Generate them once, and
again after a contract's interface changes:

```sh
npm ci
stellar contract build && npm run build:clients
npm run test        # stops and names any client that is missing
npm run typecheck   # app, app-lib and the harness
```

### Building the dApp

The dApp signs for the network in the `PUBLIC_STELLAR_*` variables, read from
`app/.env` or the shell, and for the local network when they are unset. Its
contract ids come from `environments.toml`, for the environment named by
`ADDRESSES_ENV`: `staging` (testnet) by default, `development` for a local
network. The build reads `ADDRESSES_ENV` from the shell only, never from
`app/.env`, so set it on the command line or in the host's build settings. When
`PUBLIC_STELLAR_NETWORK_PASSPHRASE` differs from that environment's network
passphrase, the build and the dev server stop and name both.

### Integration & On-Chain Tests

From a fresh clone to a vault set deployed on a local network. Run these inside
`nix develop`, or with the toolchain from "Without Nix" plus Node 22 and Docker.

```sh
# A local Stellar network, RPC at http://localhost:8000/rpc
docker run --rm -d -p 8000:8000 --name stellar-local \
  docker.io/stellar/quickstart:v687-b1580.1-latest@sha256:7711899e9942c60316ebacf8ab901be15bed7a5a31705d847b55375ff3bc8356 \
  --local --enable core,rpc --protocol-version 30

npm ci                                         # JS dependencies, including the harness
stellar contract build                         # contract wasms
npm run build:clients                          # TypeScript clients from the wasms
HARNESS_NETWORK=local npm run deploy -w scripts/harness
```

`HARNESS_NETWORK` defaults to `local`; `testnet` deploys to testnet and rewrites
the addresses table above and `[staging.contracts]` in `environments.toml`.
Commit both files after a testnet deploy: the app's build reads those IDs, so
until the change is committed it points at the previous contracts. The local
deploy funds its accounts from the quickstart root key, so it needs no
`stellar keys` identity.

The first deploy writes a secret key for each harness account to
`.env.keys.<network>` at the repository root, and later deploys reuse them. Back
that file up and never commit it. The
[harness README](./scripts/harness/README.md#account-keys) explains how to use a
key you already hold for an account. One of those accounts, `kyc-provider`
(`KYC_PROVIDER_SECRET`), owns the test claim issuer and signs the suites'
claims; a key file made before it existed gets it from
`npm run keys -w scripts/harness`.

Output of a real run from a fresh clone. Contract IDs differ on every run.

```text
> @strata-vault-kit/harness@0.1.0 deploy
> tsx deploy.ts

deploying to local (http://localhost:8000/rpc)
account keys in .env.keys.local (15 new)
funded 15 accounts; 0 already existed
asset contract CAVOIGEEWM7DNRZC3TJZ72AV4AIU3JYE4Z57AHXLNKDZMSMBWAW64ZUH
returned the deposit asset of 0 accounts to its issuer
compliance CA3Y7U6YVAQZZXD3UK2HWMQKWANPGNURZ7GIZTBCA6DJEUI6REBYA5LN
investor_identity wasm a9a589679f968d5ad401b266605750519c091f195daf679f4c19eb774ff5c0f1
claim_issuer wasm d681fadec29741dca3d4584eda9b704655c49d4cbbff4a5a3e6602d64ef2abb4
claim_topics CBNYSAQXOXPOLFNQPMH725JKJ5HSDS5LXJU6NJO2ELVQ4QCWO35BQ44M
identity_registry CCY5GAM2NGRM3KQ6GXTDLYJ6D6EIHFT56FTG2LYAIDF7SJLH4YMOCL6U
identity_verifier CCDHI3LORDHM6M3WLDACNWQV6SATNJ2UEEFIQHVROJ63SMBKMRODHOFF
claim_issuer CAIYHTPUGV23L4UF4P7LJ6EVIW3BUK66G3BBAYOPOMKBMMXFBRXA7JWJ
share_token CCOMOPGDP6EZ3QTVRPVKWJTOITMH2WMMHYNWAK7S4OYQ73QW5KG55VN6
nav_oracle CAMKCWZETCYY7A4VUEWKHEFBKQPWJLMFLWZ6FZVBVVFST2BB34UQ6F7C
async_vault CBFPR64EHKCFPVW2TWO6O65CDB4EH5XPFGA2OJHBXO4SXQGLEL3OJWEE
sep40_feed CBUK7DDAO454YLJKQYYJPODBACQ5BKGOBVSBRZ3F7BI4LMEWOU2PZ6QE
commit <sha>
clients generated
vault holds share_token manager role
share_token has a backup compliance holder
share_token bound to the vault, setup finished
claim_topics requires topic 1 from claim_issuer
claim_issuer accepts claims signed by kyc-provider
identity_registry checks claims with identity_verifier
claim_topics bound to the vault, setup finished
identity_registry bound to the vault, setup finished
identity_verifier bound to the vault, setup finished
vault is a protocol address of identity_verifier
identity_verifier is ready for the vault
share_token bound to compliance
compliance bound to the vault, setup finished
nav_oracle bound to the vault, setup finished
vault notice set to 10 seconds
vault minimum epoch duration set to 86400 seconds
vault setup finished
health {"addresses_distinct":true,"allowlisted":true,"compliance_bound":true,"compliance_governed":true,"custodian_set":true,"decimals_match":true,"feed_answers":true,"feed_valid":false,"freshness_covers_notice":true,"identity_ready":true,"min_epoch_duration_set":true,"oracle_bound":true,"setup_open":false,"sole_token_manager":true,"token_bound":true,"vault_unfrozen":true}
sep40_feed follows the vault
wrote deployed.local.json
```

The addresses land in `scripts/harness/deployed.local.json`; a later deploy
keeps the previous file as `deployed.local.<timestamp>.json`. Then run the
integration suites against that deployment:

```sh
npm run test:happy-path -w scripts/harness
npm run test:guards -w scripts/harness
CARGO_TARGET_DIR=target/short-wind-down stellar contract build --package async-vault --features short_wind_down
npm run test:wind-down -w scripts/harness
```

Deploy afresh before each run of the suites. The deploy sets the vault's
notice to twice the oracle cooldown (10 seconds on the local network, 120 on
testnet), and the suites wait out the notice before they price an epoch. It
also sets a minimum epoch duration of one day on every network, so an
outsider can eventually seal an epoch the manager leaves open; the guards
suite checks the refusal before that minimum elapses, since waiting a real
day is not practical for a test run.
`test:wind-down` ignores `deployed.local.json`: it deploys its own throwaway
vault set, built from the `short_wind_down` wasm above, so it can reach an
active wind-down without the real seven-day minimum.

Each deploy first returns any deposit asset the harness accounts hold to its
issuer, so every holder starts a new set at zero. Deploy again and the suites
run again on the same network.

### Keeping a deployment alive

Every contract extends its own storage when it is called, but a deployment
nobody calls archives after 30 days. Keep the contracts callable with:

```sh
STELLAR_ACCOUNT=<identity name> npm run extend -w scripts/harness
```

Give `STELLAR_ACCOUNT` the name of a stellar CLI identity, never a secret key.
The [harness README](./scripts/harness/README.md) says why, and how to add one.

It reads the testnet contracts from `environments.toml` and covers four kinds
of entry: each contract instance, the Wasm it runs, the Wasm the identity
registry deploys investor identities from, and each pending timelock change.
It restores any of them that has archived, then extends each by 30 days on
the local network and testnet, and by 120 days on mainnet. `--days <n>` sets
another length; it refuses one past the network's maximum entry lifetime (179
days on the public networks). Any funded account pays, since extending needs
no authority. Use `--env <name>` for another environment, or
`--config <record>` for a deployment record.

It extends nothing else. Other entries, such as investors' identity contracts,
epochs, requests, balances and roles, still archive when nobody uses them.
Nothing in them is lost: the next call that needs an archived entry restores
it, and the account that sends that call pays the restore fee. For a holder's
balance or request, that is usually the holder, on their next call. The
[TTL policy](./docs/kit-spec.md#5-storage-lifetime-ttl-policy) says what each
contract extends on its own and how a restore works.

With `--config`, it uses the network the record names (`local`, `testnet` or
`mainnet`) unless `--env` names another environment, and it prints the network
and RPC it uses before it sends anything. Put flags after `--`, or npm
swallows them: `npm run extend -w scripts/harness -- --config <record>`.

## Reference base

Built on our own
[`stellar-vault-demo-dapp`](https://github.com/BootNodeDev/stellar-vault-demo-dapp),
a working testnet demo. This repo is the productized version of it: code moves
across deliberately, with the roles, pause and configuration the demo never had.
