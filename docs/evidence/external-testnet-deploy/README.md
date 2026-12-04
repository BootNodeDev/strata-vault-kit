# External testnet deploy

Made by [Roberson C. Dresch](https://github.com/rcostadresch) at
[The Aha Company](https://theaha.co) on 3 December 2026.

Strata was deployed to Stellar testnet with the
[Configuration Guide](../../CONFIGURATION.md), the
[Integration Quickstart](../../INTEGRATION_QUICKSTART.md) and the
[Deployment Runbook](../../DEPLOYMENT_RUNBOOK.md), without input from the
Strata team. Everything ran smoothly.

The contracts are at
[`3f26244`](https://github.com/BootNodeDev/strata-vault-kit/commit/3f26244b6388590066fa64041e25f0a74193ab48),
the version named for Tranche 3, deployed with the repository's testnet values
from a Mac with Apple silicon, Node.js 22 and Rust 1.97.0. The quickstart pins
`stellar` 27.0.0, and the 26.1.0 already installed worked without issues.

## Deployed addresses

| Contract | Address |
| --- | --- |
| `async_vault` | [`CBISBGIYXD3RJQ2OPDCZNNK3PCRMG2Q633CFAQ4XC6MYVSPYDV4WVYUM`](https://stellar.expert/explorer/testnet/contract/CBISBGIYXD3RJQ2OPDCZNNK3PCRMG2Q633CFAQ4XC6MYVSPYDV4WVYUM) |
| `share_token` | [`CB7SRV3MCRSENU6GKHXJD4OMJXL2ZQHQEEBFIGVBMXZ4SS5FBSWLMNJD`](https://stellar.expert/explorer/testnet/contract/CB7SRV3MCRSENU6GKHXJD4OMJXL2ZQHQEEBFIGVBMXZ4SS5FBSWLMNJD) |
| `nav_oracle` | [`CAQCPQGMWUG2B7UHPOXVEQUMDAA4MB3Y2CHQ26BTZQFMY5FR2YLME6WG`](https://stellar.expert/explorer/testnet/contract/CAQCPQGMWUG2B7UHPOXVEQUMDAA4MB3Y2CHQ26BTZQFMY5FR2YLME6WG) |
| `sep40_feed` | [`CB6OWOMHLF34YP3KKJSDIEVSZNBERJXDHOSOBQPMVHR7PPCC7YUFOEEN`](https://stellar.expert/explorer/testnet/contract/CB6OWOMHLF34YP3KKJSDIEVSZNBERJXDHOSOBQPMVHR7PPCC7YUFOEEN) |
| `compliance` | [`CA4CNQZLNAJ3CDVY357WGRCPJLVGQZ4L3JPQABOFPVEUT2XYLAWS44IW`](https://stellar.expert/explorer/testnet/contract/CA4CNQZLNAJ3CDVY357WGRCPJLVGQZ4L3JPQABOFPVEUT2XYLAWS44IW) |
| `identity_registry` | [`CAF7MRMT6ETLAALELHBLZSZYQKIVYJFHBHREOOZ5E6R2LG7YGXPPV4ET`](https://stellar.expert/explorer/testnet/contract/CAF7MRMT6ETLAALELHBLZSZYQKIVYJFHBHREOOZ5E6R2LG7YGXPPV4ET) |
| `identity_verifier` | [`CCRFN6EUJYFCB3RPTRL2DWJRXFJGNL3DH3AFQN6ID5BSWR63VSNU6PGX`](https://stellar.expert/explorer/testnet/contract/CCRFN6EUJYFCB3RPTRL2DWJRXFJGNL3DH3AFQN6ID5BSWR63VSNU6PGX) |
| `claim_topics` | [`CD6FSM4OVYUMXOPCTSGVNPG7BVCWHF4UIUXTB65RAZKOLYON3CV257ZO`](https://stellar.expert/explorer/testnet/contract/CD6FSM4OVYUMXOPCTSGVNPG7BVCWHF4UIUXTB65RAZKOLYON3CV257ZO) |
| `claim_issuer` | [`CBBLMKJWL3NXC4GLQERP2BAGMYBR25HRQXOD7ZDTPED3TFRTMYGYKUNM`](https://stellar.expert/explorer/testnet/contract/CBBLMKJWL3NXC4GLQERP2BAGMYBR25HRQXOD7ZDTPED3TFRTMYGYKUNM) |
| `asset` (test USDC) | [`CCCPLN5YDSLSYWA24ZUP4FXV6XYT2MNSAHSP4NBMFJNRA5VTPSVPHYHE`](https://stellar.expert/explorer/testnet/contract/CCCPLN5YDSLSYWA24ZUP4FXV6XYT2MNSAHSP4NBMFJNRA5VTPSVPHYHE), issued by [`GDKGLA2EL6YPYQFAW7V3YYGDMALYN42HD5VGBZ5VHBRBQMVVKFRLKNYH`](https://stellar.expert/explorer/testnet/account/GDKGLA2EL6YPYQFAW7V3YYGDMALYN42HD5VGBZ5VHBRBQMVVKFRLKNYH) |
| `sep40_consumer` (a contract reading the feed) | [`CDIUTKAKEZDJTWIID3AB3WDMY664UUCAYCFA7D73S5J6P4AX3MPRKRNU`](https://stellar.expert/explorer/testnet/contract/CDIUTKAKEZDJTWIID3AB3WDMY664UUCAYCFA7D73S5J6P4AX3MPRKRNU) |

The code on chain matches the deploy record, and the vault's `health()`
reports a live deployment. Every contract except the test USDC was created by
the deployer account
[`GAVKIFOJZTM7C4KYNDOTAMWFJ475SUUITOGDMOWQ3UR67H7Y5DIXD66M`](https://stellar.expert/explorer/testnet/account/GAVKIFOJZTM7C4KYNDOTAMWFJ475SUUITOGDMOWQ3UR67H7Y5DIXD66M),
whose history lists the deploy transactions.

## Steps and time

The Integration Quickstart was followed from top to bottom, up to the SEP-1
file. After that came the happy path, the seed and the redemption queue, the
three investor flows the harness README lists. Every test passed.

Reading the three documents took around an hour, mostly the Deployment Runbook
and the Configuration Guide. After that, the quickstart is straightforward. The
deploy took around 10 minutes, and the investor flows fit in the same sitting.

All 24 transactions of the run succeeded. A few of them are linked below.

| What | Transaction |
| --- | --- |
| The attester reports a NAV of 1.00 | [`ec1a06ca…2bc3`](https://stellar.expert/explorer/testnet/tx/ec1a06ca1d53d49cbdf70580ec86626ee734e52a082a7ef1dd356cb96a412bc3) |
| The consumer contract reads the share price through SEP-40 | [`797b2eed…e12a`](https://stellar.expert/explorer/testnet/tx/797b2eed57136590328f3188c42b7b36fad5c0aa06b9a3cda782ba10bdc0e12a) |
| A holder onboards with a KYC claim | [`c12c04f5…c976`](https://stellar.expert/explorer/testnet/tx/c12c04f5d3b7918fdf6a152de9a3282e3156e25768c7efbf3ea30409c7d6c976) |
| The manager seals an epoch | [`1f0aa2f8…5467`](https://stellar.expert/explorer/testnet/tx/1f0aa2f8b5a6b21dc434377c0c0cedffe0e95034da74a8ef58bf0ef1cec35467) |
| A holder requests a redemption | [`570d76e4…5cf2`](https://stellar.expert/explorer/testnet/tx/570d76e4f93adf3820a0227c02cf1ff9787e72ff3654de144f8cee7f4ad75cf2) |
| The holder claims the cash | [`3d189985…ddd8`](https://stellar.expert/explorer/testnet/tx/3d18998512e515c16f2d010e9996346741d59b2a88cc0bdd3f21aec9b217ddd8) |

## Suggested reading order

1. The Integration Quickstart, for the whole testnet path and the output each
   step should show.
2. The Configuration Guide, for what gets decided at launch, like the deposit
   asset, the five authorities and the oracle's limits, and what each value
   changes for investors and operators.
3. The Deployment Runbook, for recovering a stopped deploy and for what mainnet
   needs, like the hand-over, multisig and keeping a deployment alive.

The testnet values are fine for trying the kit. Anyone planning a real fund
should understand each value before choosing it, and that is what the
Configuration Guide and the runbook are for.

## Suggestion

Nothing blocked the deploy. One idea that could make the kit more useful is a
testnet option to deploy against an existing asset, such as Circle's testnet
USDC, so teams can try the asset they plan to use. Today the testnet deploy
always issues its own test USDC, while the mainnet deploy already takes an
existing asset. It would add some friction to the happy path, since holders
would need USDC from a faucet, so in the end the choice is up to whoever is
deploying.

## Quote

> Strata is a solid kit, and the setup is pretty straightforward. I deployed it
> to testnet on my own and ran the investor flows end to end without needing
> the team's help. Everything ran smoothly, which was great.
>
> Roberson C. Dresch

The quote can be used publicly, naming Roberson C. Dresch and The Aha Company.

## Secrets

No secret key is in this folder. The fifteen testnet keys stay in a git-ignored
`.env.keys.testnet` on the deployer's machine.
